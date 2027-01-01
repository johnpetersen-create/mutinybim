/**
 * @jest-environment node
 *
 * Scripts from an outside assistant over /mcp, and what survives a restart.
 *
 * - The rooftop unit recipe end to end: the assistant reads the reference
 *   (scripts ready), checks the starter part script, previews it (nothing
 *   saved) and saves its part types after the person approves in the
 *   assistant's own box.
 * - A layout script: preview changes nothing; bim_apply_output waits for the
 *   person on the approvals page and lands when they approve. A model shared
 *   view-only previews but never lands, and nobody is asked.
 * - A restart: the assistant's session carries on (with the family it turned
 *   on) and a change approved after the restart still lands.
 * - A script is sent once: the preview names it by id, and the id still lands
 *   after a restart, in a new session of the same person, and for nobody
 *   else (kept scripts live in the account database).
 *
 * The runner here is the open local one (this test runs on any computer);
 * the sealed box it runs in on the server is script-sandbox.test.ts.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { prepareShowcaseCopies } from "@permitzip/bim-first-party/seed";
import { encodePng, outputHash, toolFamily } from "@permitzip/bim-mcp";
import { KIT_EXAMPLE_SOURCES, parseScriptOutput, starterScriptItems } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react/pure";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { branchApprovalsOf, commandSchema, type BranchApprovals } from "@permitzip/bim-kernel";
import { confirmAddress, shareByInvitation } from "../__fixtures__/invitation";
import { seedTeamShare } from "../__fixtures__/team-share";
import { ApprovalNotices } from "../client/ApprovalNotices";
import { Approvals } from "../client/approvals";
import { createApp, type App } from "../src/app";
import { approvalStanding, type ApprovalPlanEvidence } from "../src/approval-plan";
import { webRest } from "../src/db-supabase";
import { ifcReferences } from "../src/ifc-references";
import { managedFiles } from "../src/managed-files";
import { createUploads, type Upload } from "../src/uploads";
import { createLocalWebStorage } from "../src/web-storage";
import { hostedChecks } from "../src/hosted-checks";
import { mergeProposalChecks } from "@permitzip/bim-lint";
import { roomyStorage } from "./support/roomy-storage";
import { hostedPlans } from "../src/ifc-plan-backgrounds";
import { hostedSurfaces, registeredRevisions } from "@permitzip/bim-mcp/linked-ifc";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import { readConfig, type WebConfig } from "../src/config";
import { localScripts, type HostedScripts } from "../src/script-sandbox";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const REDIRECT = "https://assistant.example/oauth/callback";
const EDIT_FAMILY = toolFamily("bim_create_level") ?? "";
const runner = new LocalScriptRunner({ repoRoot: REPO_ROOT });
const scripts: HostedScripts = localScripts(runner);
// Build the shared local bundle before the first MCP request deadline,
// even when a single preview or approval test runs on its own.
beforeAll(async () => {
  expect(await runner.availability()).toEqual({ ok: true });
}, 180_000);
afterAll(() => runner.dispose());

let dataDir = "";
let port = 0;
let app: App | null = null;
let base = "";

function config(p: number): WebConfig {
  return { port: p, host: "127.0.0.1", origin: `http://127.0.0.1:${p}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false };
}

async function start(approvalWaitMs = 1_500, applyAnswerMs?: number, extra: Partial<WebConfig> = {}): Promise<void> {
  if (!port) {
    const probe = createApp(config(0), { editor: false, scripts });
    await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
    const address = probe.server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    port = address.port;
    await probe.close();
  }
  app = createApp({ ...config(port), ...extra }, { editor: false, approvalWaitMs, scripts, storage: roomyStorage, ...(applyAnswerMs !== undefined ? { applyAnswerMs } : {}) });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
}

async function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}

async function makeModel(cookie: string, name: string): Promise<string> {
  const response = await post("/models", { name, start: "blank" }, cookie);
  const id = response.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model id");
  return id;
}

/** Registers "Test Assistant", the person allows it, and the code is swapped for an access token. */
async function signInAssistant(cookie: string, scope = "models"): Promise<string> {
  const registered = (await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) })).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", scope, resource });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const token = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() });
  return ((await token.json()) as { access_token: string }).access_token;
}

/** What the assistant's approval box answers. "cancel": closed without a choice. */
type BoxAnswer = "accept" | "decline" | "cancel";

async function connect(access: string, elicit?: (message: string) => BoxAnswer | Promise<BoxAnswer>): Promise<Client> {
  const client = new Client({ name: "test-assistant", version: "1.0.0" }, elicit ? { capabilities: { elicitation: {} } } : {});
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      const said = await elicit(String(request.params.message));
      return said === "accept" ? { action: "accept", content: { approve: true } } : { action: said };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return client;
}

type Body = Record<string, unknown>;

async function call(client: Client, name: string, args: Body): Promise<Body> {
  const result = await client.callTool({ name, arguments: args });
  const text = ((result as { content?: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

async function waitingApproval(cookie: string, attempts = 60): Promise<string> {
  for (let i = 0; i < attempts; i += 1) {
    // The history page can still link an earlier, already approved branch creation.
    const id = (await (await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie } })).text()).match(/\/approvals\/([0-9a-f-]{36})"/)?.[1];
    if (id) return id;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("no approval request appeared");
}

/** #1402: the model owner's branch approval rule, set on Main. */
const APPROVALS_SCRIPT = (approvals: BranchApprovals) => `import { defineScript, branches } from "@permitzip/bim-script";
  export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.setApprovals(ctx, { approvals: ${JSON.stringify(approvals)} }); } });`;

const LEVEL_SCRIPT = (id: string, name: string, mm: number) =>
  [
    'import { defineScript } from "@permitzip/bim-script";',
    "export default defineScript({",
    '  kind: "layout",',
    "  reads: { levels: true },",
    "  parameters: {},",
    "  run(ctx) {",
    `    ctx.edit({ type: "create_level", levelId: "${id}", name: "${name}", elevationMm: ${mm} });`,
    "  },",
    "});",
    "",
  ].join("\n");

/** Mount the shipped editor notice in a browser DOM. Supply only the real session cookie from this fixture's signup. */
async function approveInEditor(cookie: string, modelId: string, modelName: string, requestId: string, beforeClick: () => Promise<void>): Promise<void> {
  const dom = new JSDOM("<!doctype html><body></body>", { url: `${base}/m/${modelId}`, pretendToBeVisual: true });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const replace = (key: string, value: unknown) => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  const network = globalThis.fetch;
  const answers: string[] = [];
  replace("window", dom.window);
  replace("document", dom.window.document);
  // Node's fetch has no browser cookie jar or document origin. Forward only the editor's same-origin requests.
  replace("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (typeof input !== "string" || !input.startsWith("/") || input.startsWith("//")) return network(input, init);
    const url = new URL(input, base);
    if (url.pathname !== "/api/hosted/approvals/waiting" && url.pathname !== `/approvals/${requestId}`) throw new Error(`unexpected editor request: ${url.pathname}`);
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    if (init?.method === "POST") {
      headers.set("origin", base);
      answers.push(String(init.body));
    }
    return network(url, { ...init, headers });
  });
  try {
    const onSignedOut = jest.fn();
    const ui = render(createElement(ApprovalNotices, { approvals: new Approvals(modelId), modelId, modelName, onSignedOut }));
    const button = await ui.findByRole("button", { name: "Approve" });
    expect(ui.getByRole("region", { name: "Waiting for your approval" }).textContent).toContain("to change this model");
    expect(ui.getByRole("link", { name: "See exactly what changes" }).getAttribute("href")).toBe(`/approvals/${requestId}`);
    await beforeClick();
    expect(answers).toEqual([]);
    fireEvent.click(button);
    // The disabled button contains a spinner while the answer is being sent. Wait for the notice itself to leave.
    await waitFor(() => expect(ui.queryByTestId("approval-notice")).toBeNull());
    expect(answers).toEqual(["decision=approve"]);
    expect(onSignedOut).not.toHaveBeenCalled();
  } finally {
    cleanup();
    // React's scheduler can still hold a setImmediate task that reads `window`.
    // Let it run while the JSDOM globals exist, or it throws after they are removed.
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    dom.window.close();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

/** Click the actual form on the approvals page and submit what the clicked button put in the form. */
async function approveOnPage(cookie: string, requestId: string): Promise<void> {
  const url = `${base}/approvals/${requestId}`;
  const html = await (await fetch(url, { headers: { cookie } })).text();
  const dom = new JSDOM(html, { url });
  try {
    const button = dom.window.document.querySelector<HTMLButtonElement>('button[value="approve"]');
    const form = button?.form;
    if (!form || !button) throw new Error("no approval form");
    expect(form.method).toBe("post");
    expect(new URL(form.action).pathname).toBe(`/approvals/${requestId}`);
    const submitted = Promise.withResolvers<Response>();
    form.addEventListener("submit", (raw) => {
      raw.preventDefault();
      const event = raw as SubmitEvent;
      const data = new dom.window.FormData(form, event.submitter);
      void post(new URL(form.action).pathname, Object.fromEntries([...data].map(([key, value]) => [key, String(value)])), cookie).then(submitted.resolve, submitted.reject);
    }, { once: true });
    button.click();
    expect((await submitted.promise).ok).toBe(true);
  } finally {
    dom.window.close();
  }
}

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-scripts-"));
  port = 0;
  await start();
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

async function hostedFiles(owner: string, modelId: string) {
  const response = await fetch(`${base}/models/${modelId}/files`, { headers: { cookie: owner } });
  expect(response.status).toBe(200);
  const dom = new JSDOM(await response.text());
  try {
    return [...dom.window.document.querySelectorAll('[data-testid="model-file"] a[download]')].map((a) => a.getAttribute("href"));
  } finally {
    dom.window.close();
  }
}

test("linkedPointSamples carries only the requested host measurements through an authorized script", async () => {
  await app?.close();
  const read = jest.fn(async (model: string, allowed: () => Promise<boolean>, points?: readonly { xMm: number; yMm: number }[]) => {
    if (!await allowed()) throw new Error("Access denied.");
    const samples = points?.map(p => ({ ...p, status: "hit" as const, hits: [{
      modelId: "ref-" + model, revision: "aligned", globalId: "roof", ifcClass: "IFCROOF", zMm: [7000, 7220],
    }] }));
    return { sources: [{ modelId: "ref-" + model, label: "Synthetic", elements: [] }], samples, note: null };
  });
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({
      ...createLocalWebStorage(context),
      ifc: { registrationEmpty: async () => false, revisions: async () => [], surfaces: read, open: async () => null, reap: async () => {}, change: async () => null,
        plans: async () => { throw new Error("Unexpected plan read during mesh sampling"); },
        isCurrentSource: async () => { throw new Error("Unexpected source download"); },
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [] },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  const allowed = await makeModel(owner, "Mine");
  const denied = await makeModel(await signUp("other@example.com", "Other"), "Other");
  const client = await connect(await signInAssistant(owner));
  try {
    const source = [
      'import { defineScript } from "@permitzip/bim-script";',
      'export default defineScript({ kind: "report", reads: { linkedPoints: [{ xMm: 100, yMm: -200 }] }, parameters: {},',
      '  run(ctx) { ctx.report("mesh", ctx.model.linkedPointSamples()); } });',
    ].join("\n");
    const run = (model_id: string) => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, script: { source } });
    const report = await run(allowed);
    expect(report).toMatchObject({ status: "reported", report: [{ label: "mesh", value: [
      { xMm: 100, yMm: -200, status: "hit", hits: [{ modelId: "ref-" + allowed, globalId: "roof", zMm: [7000, 7220] }] },
    ] }] });
    expect((await run(denied)).report).toBeUndefined();
    expect(read.mock.calls.map(c => c[0])).toEqual([allowed]);
  } finally { await client.close(); }
}, 120000);

test("authenticated action review binds allowed levels and native writes to the separately downloaded saved IFC", async () => {
  const owner = await signUp("author@example.com", "Example Author");
  const editor = await signUp("editor@example.com", "Example Editor");
  const modelId = await makeModel(owner, "Action review");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: "editor@example.com", role: "edit" });
  const access = await signInAssistant(owner);
  const client = await connect(access);
  const other = await connect(await signInAssistant(editor));
  try {
    const target = { project_id: HOSTED_PROJECT_ID, model_id: modelId };
    const before = (await app?.models.head(modelId))!;
    const levels = Object.values(before.elements).filter((e) => e.kind === "level").map((e) => e.id).sort();
    const reviewed = "ctx.reviewActions();";
    const readLevels = 'ctx.report("Allowed levels", ctx.model.levels().map((level) => level.id).sort());';
    const source = LEVEL_SCRIPT("reviewed-level", "Approved storey", 4000).replace("ctx.edit(", [
      reviewed, readLevels,
      'ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Excluded", fileName: "excluded.ifc" });',
      "ctx.edit(",
    ].join("\n"));
    const script = { source, reads: { levels: true } };
    const reference = await call(client, "bim_script_reference", { search: "reviewActions" });
    expect(reference.hits).toContainEqual(expect.objectContaining({ kind: "function", name: "ctx.reviewActions" }));
    const checked = await call(client, "bim_check_output", { script });
    expect(checked).toMatchObject({ status: "ok" });
    const preview = await call(client, "bim_run_script", { ...target, script: { id: checked.script_id } });
    expect(preview).toMatchObject({
      status: "previewed", report: [{ label: "Allowed levels", value: levels }],
      action_receipt: {
        status: "staged",
        input: { base_revision: before.revision, declared_reads: script.reads, allowed_slice_hash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
        proposed: { model: { records: { ids: ["reviewed-level"] } }, files: [{ file_name: "excluded.ifc", status: "excluded" }] },
      },
    });
    const args = (preview.apply_with as { args: Body }).args;
    const receipt = preview.action_receipt as Body;
    expect(receipt.id).toEqual(expect.stringMatching(/^sha256:[a-f0-9]{64}$/));
    expect(args.action_receipt_id).toBe(receipt.id);
    const pending = await call(client, "bim_apply_output", args);
    const unattempted = { id: receipt.id, status: "unattempted", actual: { model: "unattempted", file_writes: [] } };
    expect(pending).toMatchObject({ status: "not_approved", action_receipt: unattempted });
    expect((pending.action_receipt as Body).actual).not.toHaveProperty("writes");
    expect(await app?.models.head(modelId)).toEqual(before);
    expect(await hostedFiles(owner, modelId)).toEqual([]);
    const ownerApproval = await waitingApproval(owner);
    await approveOnPage(owner, ownerApproval);

    // The owner's kept script is private. The editor needs a separate approval even with a valid preview.
    expect(await call(other, "bim_apply_output", args)).toMatchObject({ status: "refused", nothing_changed: true });
    expect(await app?.models.head(modelId)).toEqual(before);
    expect(await hostedFiles(owner, modelId)).toEqual([]);

    const editorPreview = await call(other, "bim_run_script", { ...target, script });
    expect(editorPreview).toMatchObject({
      status: "previewed", action_receipt: { status: "staged", input: { base_revision: before.revision }, proposed: receipt.proposed },
    });
    const editorArgs = (editorPreview.apply_with as { args: Body }).args;
    const editorPending = await call(other, "bim_apply_output", editorArgs);
    expect(editorPending).toMatchObject({
      status: "not_approved", nothing_changed: true,
      action_receipt: { ...unattempted, id: (editorPreview.action_receipt as Body).id },
    });
    const editorApproval = await waitingApproval(editor);
    expect(editorApproval).not.toBe(ownerApproval);
    expect(editorPending.message).toContain(`/approvals/${editorApproval}`);
    expect((await post(`/approvals/${editorApproval}`, { decision: "decline" }, editor)).status).toBe(200);
    expect(await app?.models.head(modelId)).toEqual(before);
    expect(await hostedFiles(owner, modelId)).toEqual([]);

    // Even identical edits cannot borrow approval from a different source.
    const changed = { ...script, source: source.replace(reviewed, reviewed + " /* changed */") };
    const refused = await call(client, "bim_apply_output", { ...args, script: changed });
    expect(refused).toMatchObject({ status: "stale_preview", nothing_changed: true, action_receipt: unattempted });
    expect(await app?.models.head(modelId)).toEqual(before);
    expect(await hostedFiles(owner, modelId)).toEqual([]);

    const saved = await call(client, "bim_apply_output", args);
    const revision = before.revision + 1;
    expect(saved).toMatchObject({ status: "saved", revision, action_receipt: {
      id: receipt.id, input: receipt.input, status: "applied", actual: {
        model: "applied", committed_revision: revision, writes_status: "observed", file_writes: [],
        writes: { updated: { ids: ["reviewed-level"] }, removed: { ids: [] } },
      },
    } });
    expect((await app?.models.head(modelId))?.elements["reviewed-level"]).toMatchObject({ name: "Approved storey" });
    expect(await hostedFiles(owner, modelId)).toEqual([]);

    // A fresh authenticated read can export the committed model. The excluded request stays excluded.
    const fresh = await connect(access);
    try {
      const read = { reads: script.reads, source: `import { defineScript } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
          ${readLevels}
          ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Saved level", fileName: "saved.ifc" });
        } });` };
      expect(await call(fresh, "bim_check_output", { script: read })).toMatchObject({ status: "ok" });
      const report = await call(fresh, "bim_run_script", { ...target, script: read });
      expect(report).toMatchObject({
        status: "reported", report: [{ value: [...levels, "reviewed-level"].sort() }],
        exported_files: [{ target: "ifc", revision }],
      });
      const [file] = report.exported_files as [{ download_url: string; sha256: string }];
      const download = await fetch(file.download_url, { headers: { cookie: owner } });
      expect(download.status).toBe(200);
      const bytes = Buffer.from(await download.arrayBuffer());
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
      expect(bytes.toString()).toContain("Approved storey");
      expect(await hostedFiles(owner, modelId)).toEqual([new URL(file.download_url).pathname]);
      expect((await app?.models.head(modelId))?.revision).toBe(revision);
    } finally {
      await fresh.close();
    }
  } finally {
    await other.close();
    await client.close();
  }
}, 120_000);

test("the hosted files list and downloads stay empty until the exact export-bearing edit is approved and saved", async () => {
  const owner = await signUp("author@example.com", "Example Author");
  const unintended = await signUp("other@example.com", "Other User");
  const modelId = await makeModel(owner, "Example Export Model");
  const client = await connect(await signInAssistant(owner));
  const other = await connect(await signInAssistant(unintended));
  try {
    const savedHead = () => app?.models.head(modelId);
    const listFiles = () => hostedFiles(owner, modelId);
    const before = (await savedHead())!;
    const source = KIT_EXAMPLE_SOURCES["export-3d-object"]!;
    const preview = (scriptSource: string) => call(client, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: scriptSource, reads: { levels: true } },
    });
    const original = await preview(source);
    expect(original).toMatchObject({
      status: "previewed", approval: "ask_every_time",
      export_manifest: { destination: { model_id: modelId }, status: "pending_approval" },
    });
    expect(original.exported_files).toBeUndefined();
    expect(await listFiles()).toEqual([]);
    const originalArgs = (original.apply_with as { args: Body }).args;
    expect(await call(other, "bim_apply_output", originalArgs)).not.toMatchObject({ status: "saved" });
    const request = call(client, "bim_apply_output", originalArgs);
    void request.catch(() => {});
    const id = await waitingApproval(owner);
    expect(await request).toMatchObject({ status: "not_approved" });
    expect(await savedHead()).toEqual(before);
    expect(await listFiles()).toEqual([]);
    expect((await post(`/approvals/${id}`, { decision: "approve" }, unintended)).ok).toBe(false);
    const card = await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: owner } })).text();
    expect(card).toContain("AHU-1.glb");
    await approveOnPage(owner, id);
    const changed = await preview(source.replace('"AHU-1.glb"', '"other-destination.glb"'));
    expect(changed.label).toBe(original.label);
    expect(changed.changes).toEqual(original.changes);
    const changedArgs = (changed.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", changedArgs)).toMatchObject({ status: "not_approved" });
    expect(await savedHead()).toEqual(before);
    expect(await listFiles()).toEqual([]);
    const saved = await call(client, "bim_apply_output", originalArgs);
    expect(saved).toMatchObject({ status: "saved", revision: before.revision + 1 });
    const rows = saved.exported_files as { download_url: string; target: string; revision: number; sha256: string }[];
    expect(rows).toHaveLength(3);
    const glb = rows.find((row) => row.target === "glb")!;
    expect(glb.revision).toBe((await savedHead())?.revision);
    const bytes = Buffer.from(await (await fetch(glb.download_url, { headers: { cookie: owner } })).arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("glTF");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(glb.sha256);
    expect((await fetch(glb.download_url, { headers: { cookie: unintended } })).ok).toBe(false);
    const after = await listFiles();
    expect(after.sort()).toEqual(rows.map((row) => new URL(row.download_url).pathname).sort());
    expect(await call(client, "bim_apply_output", originalArgs)).not.toMatchObject({ status: "saved" });
    expect((await listFiles()).sort()).toEqual(after);
    const readOnly = `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
        ctx.export({ target: "glb", scope: { kind: "model" }, label: "Saved model", fileName: "read-only.glb" });
      } });`;
    const report = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: readOnly, reads: {} } });
    expect(report).toMatchObject({ status: "reported", exported_files: [expect.objectContaining({ revision: glb.revision })] });
    expect(report.apply_with).toBeUndefined();
    expect(await listFiles()).toHaveLength(4);
    expect((await savedHead())?.revision).toBe(glb.revision);
  } finally {
    await other.close();
    await client.close();
  }
}, 120_000);

test("revoking a shared editor after approval blocks the exact pending export and its retry", async () => {
  const owner = await signUp("owner@studio.example", "Studio Owner");
  const email = "author@consultant.example";
  const editor = await signUp(email, "Consultant");
  const modelId = await makeModel(owner, "Review Coordination");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email, role: "edit" });
  const user = await app!.db.userByEmail(email);
  if (!user) throw new Error("Missing invited editor");
  const before = await app!.models.head(modelId);
  const target = { project_id: HOSTED_PROJECT_ID, model_id: modelId };
  const client = await connect(await signInAssistant(editor));
  try {
    const script = { source: KIT_EXAMPLE_SOURCES["export-3d-object"]!, reads: { levels: true } };
    const preview = await call(client, "bim_run_script", { ...target, script });
    expect(preview).toMatchObject({
      status: "previewed", export_manifest: { destination: { model_id: modelId }, status: "pending_approval" },
    });
    const args = (preview.apply_with as { args: Body }).args;
    const pending = call(client, "bim_apply_output", args);
    void pending.catch(() => {});
    const approvalId = await waitingApproval(editor);
    expect(await pending).toMatchObject({ status: "not_approved" });
    await approveOnPage(editor, approvalId);
    expect(await app!.models.head(modelId)).toEqual(before);
    expect(await app!.db.files.of(modelId)).toEqual([]);

    const removed = await post(`/models/${modelId}/share/${user.id}/delete`, {}, owner);
    expect(removed.status).toBe(200);
    expect(await removed.text()).toContain("They no longer have access.");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await call(client, "bim_apply_output", args);
      expect(JSON.stringify(result)).toContain("isn't in your account or shared with you");
      expect(result.exported_files).toBeUndefined();
      expect(await app!.models.head(modelId)).toEqual(before);
      expect(await app!.db.files.of(modelId)).toEqual([]);
      expect(await app!.db.sharesOf(modelId)).toEqual([]);
    }

    // Re-admission can restore reads without restoring the previous write authority.
    await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email, role: "view" });
    const readOnly = await app!.db.sharesOf(modelId);
    expect(readOnly).toMatchObject([{ user_id: user.id, role: "view" }]);
    expect(await call(client, "bim_model_summary", target)).toMatchObject({ revision: before.revision });
    const replay = await call(client, "bim_apply_output", args);
    expect(JSON.stringify(replay)).toContain("view-only");
    expect(replay.exported_files).toBeUndefined();
    expect(await app!.db.sharesOf(modelId)).toEqual(readOnly);
    expect(await app!.models.head(modelId)).toEqual(before);
    expect(await app!.db.files.of(modelId)).toEqual([]);
  } finally {
    await client.close();
  }
}, 120_000);

test("a person returns a pinned plan only to its requesting assistant grant without applying or exporting", async () => {
  await app?.close();
  await start(10_000);
  const owner = await signUp("feedback-owner@example.test", "Review owner");
  const other = await signUp("feedback-other@example.test", "Other person");
  const modelId = await makeModel(owner, "Review feedback example");
  const access = await signInAssistant(owner);
  const otherGrant = await signInAssistant(owner);
  const client = await connect(access);
  const siblingConnection = await connect(otherGrant);
  const note = "Please shift this location away from the service clearance.";
  const source = KIT_EXAMPLE_SOURCES["export-3d-object"]!;
  const head = await app!.models.head(modelId);
  const get = (url: string, actor = owner) => fetch(`${base}${url}`, { headers: { cookie: actor } });
  const preview = (agent: Client, scriptSource: string) => call(agent, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: scriptSource, reads: { levels: true } } });
  try {
    const queued = await preview(client, source);
    expect(queued).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    const args = (queued.apply_with as { args: Body }).args;
    const active = call(client, "bim_apply_output", args);
    void active.catch(() => {});
    const id = await waitingApproval(owner);
    const path = `/approvals/${id}`;
    const page = await get(path);
    expect(page.status).toBe(200);
    const dom = new JSDOM(await page.text());
    try {
      const form = dom.window.document.querySelector<HTMLFormElement>("form[data-review-feedback]")!;
      expect(form.querySelector('button[value="return"]')?.textContent).toBe("Return for changes");
      expect(form.querySelector('textarea[name="note"]')?.getAttribute("maxlength")).toBe("800");
      expect(dom.window.document.querySelector('svg[data-feedback-panel="0"] [data-feedback-pin]')).not.toBeNull();
      expect(dom.window.document.querySelector('script[src="/static/approval-feedback.js"]')).not.toBeNull();
    } finally { dom.window.close(); }
    expect(await (await get("/static/approval-feedback.js")).text()).toContain("getScreenCTM");
    const form = { decision: "return", note, panel: "0", pin_x: "320", pin_y: "180" };
    expect((await post(path, form, other)).status).toBe(404);
    expect((await post(path, { ...form, pin_x: "900" }, owner)).status).toBe(400);
    expect(await app!.models.head(modelId)).toEqual(head);
    expect((await post(path, form, owner)).status).toBe(200);
    const result = await active;
    expect(result).toMatchObject({ status: "revision_requested", nothing_changed: true, review_feedback: { approval_id: id, model_id: modelId, base_revision: head!.revision, note, pin: { panel: 0, level: expect.any(String), x: 320, y: 180, model_mm: { x: expect.any(Number), y: expect.any(Number) } } } });
    expect(await app!.models.head(modelId)).toEqual(head);
    expect(await app!.db.files.of(modelId)).toEqual([]);
    expect((await (await get(path)).text())).toContain("Returned for changes");
    expect((await (await get(path)).text())).not.toContain(note);
    expect((await post(path, form, owner)).status).toBe(409);
    expect((await (await post(path, { decision: "approve" }, owner)).text())).toContain("Returned for changes");
    expect(await call(siblingConnection, "bim_apply_output", args)).toMatchObject({ status: "not_approved", nothing_changed: true });
    expect(await call(siblingConnection, "bim_apply_output", args)).not.toHaveProperty("review_feedback");
    expect(await call(client, "bim_apply_output", args)).toEqual(result);

    await siblingConnection.close();
    await app!.close();
    await start();
    // Restore the authenticated session on the same origin. Node can try one old keep-alive socket first.
    await client.listTools().catch((err: unknown) => {
      if (!String(err).includes("fetch failed")) throw err;
      return client.listTools();
    });
    const original = client;
    try {
      expect(await call(original, "bim_apply_output", args)).toEqual(result);
      const revised = await preview(original, source.replace('"AHU-1.glb"', '"revised-ahu.glb"'));
      const revisedArgs = (revised.apply_with as { args: Body }).args;
      const holding = await call(original, "bim_apply_output", revisedArgs);
      expect(holding).toMatchObject({ status: "not_approved" });
      expect(holding).not.toHaveProperty("review_feedback");
      const newId = String(holding.message).match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
      expect(newId).toBeDefined();
      expect(newId).not.toBe(id);
      // A late response with no live apply call still reaches only this grant's exact retry.
      expect((await post(`/approvals/${newId}`, { decision: "return", note: "Check the revised name too." }, owner)).status).toBe(200);
      expect(await call(original, "bim_apply_output", revisedArgs)).toMatchObject({ status: "revision_requested", review_feedback: { approval_id: newId, note: "Check the revised name too." } });
      expect(await app!.models.head(modelId)).toEqual(head);
      expect(await app!.db.files.of(modelId)).toEqual([]);
    } finally { await original.close(); }
  } finally { await client.close(); await siblingConnection.close(); }
}, 120_000);

test("a physical script routes to exact before/after review, with restart, light/dark and stale refusal", async () => {
  const email = "plan-owner@example.test";
  const owner = await signUp(email, "Plan owner");
  const other = await signUp("plan-other@example.test", "Other person");
  const modelId = await makeModel(owner, "Plan review example");
  const account = (await app!.db.userByEmail(email))!;
  const forms: string[] = [];
  const client = await connect(await signInAssistant(owner), (words) => (forms.push(words), "accept"));
  const reads = { levels: true, kinds: ["wall"] };
  const before = (await app!.models.head(modelId))!;
  function argsFor(model: string, scriptSource: string) {
    return { project_id: HOSTED_PROJECT_ID, model_id: model, script: { reads, source: scriptSource } };
  }
  const seed = `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      for (const [elementId, y] of [["move-wall", 0], ["delete-wall", 600]] as const) ctx.edit({ type: "create_element", kind: "wall", elementId, levelId, placement: { kind: "line", start: { x: 0, y }, end: { x: 2000, y } }, size: { thicknessMm: 150 } });
    } });`;
  const change = `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      ctx.edit({ type: "set_element_placement", elementId: "move-wall", placement: { kind: "line", levelId, start: { x: 0, y: 1200 }, end: { x: 2000, y: 1200 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } });
      ctx.edit({ type: "delete_elements", ids: ["delete-wall"], policy: "disconnect" });
      ctx.edit({ type: "create_level", levelId: "nonvisual-level", name: "Nonvisual level", elevationMm: 9000 });
    } });`;
  async function ask(input: Body, useClient = client) {
    const preview = await call(useClient, "bim_run_script", input);
    expect(preview).toMatchObject({ status: "previewed" });
    const args = (preview.apply_with as { args: Body }).args;
    const result = await call(useClient, "bim_apply_output", args);
    expect(result).toMatchObject({ status: "not_approved" });
    const id = String(result.message).match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
    if (!id) throw new Error(JSON.stringify(result));
    return { args, id, url: `/approvals/${id}` };
  }
  const get = (url: string, actor = owner) => fetch(`${base}${url}`, { headers: { cookie: actor } });
  try {
    const initial = await ask(argsFor(modelId, seed));
    expect(forms).toEqual([]);
    expect(await app!.models.head(modelId)).toEqual(before);
    const initialBefore = await get(`${initial.url}?view=before`);
    expect(await initialBefore.text()).toContain("No shown outline at this level before the change.");
    await approveOnPage(owner, initial.id);
    expect(await call(client, "bim_apply_output", initial.args)).toMatchObject({ status: "saved" });
    const head = (await app!.models.head(modelId))!;
    const pending = await ask(argsFor(modelId, change));
    expect(forms).toEqual([]);
    expect(await app!.models.head(modelId)).toEqual(head);
    expect((await get(pending.url, other)).status).toBe(404);
    expect((await post(pending.url, { decision: "approve" }, other)).status).toBe(404);
    const aside = (await (await get("/api/hosted/approvals/waiting")).json()) as { waiting: unknown[] };
    expect(aside.waiting).toContainEqual(expect.objectContaining({ id: pending.id, modelId, hasPlan: true }));
    expect(JSON.stringify(aside)).not.toContain('"panels"');
    let overlay: { before: string | null; after: string | null } | undefined;
    for (const scheme of ["light", "dark"] as const) {
      await app!.db.setColorScheme(account.id, scheme);
      for (const mode of ["overlay", "before", "after"] as const) {
        const page = await get(`${pending.url}?view=${mode}`);
        expect(page.status).toBe(200);
        expect(page.headers.get("cache-control")).toBe("no-store");
        const doc = new JSDOM(await page.text());
        try {
          const { document } = doc.window;
          expect(document.documentElement.getAttribute("data-mutiny-scheme")).toBe(scheme);
          expect(document.querySelector('[data-testid="approval-plan"]')?.textContent).toContain(`Saved revision ${head.revision}`);
          expect(document.querySelector('[data-testid="approval-plan"]')?.textContent).toContain("1 changed record is not pictured");
          expect(document.querySelector("a[aria-current=true]")?.getAttribute("href")).toBe(`${pending.url}?view=${mode}`);
          const old = document.querySelector('[data-layer="before"]');
          const proposed = document.querySelector('[data-layer="after"]');
          if (mode === "overlay") {
            expect(old?.getAttribute("stroke-dasharray")).toBe("5 4");
            expect(old?.getAttribute("stroke")).toBe("var(--mutiny-danger)");
            expect(proposed?.getAttribute("stroke")).toBe("var(--mutiny-selection)");
            overlay = { before: old!.getAttribute("d"), after: proposed!.getAttribute("d") };
            expect(overlay.before).not.toBe(overlay.after);
          } else if (mode === "before") {
            expect(proposed).toBeNull();
            expect(old?.getAttribute("d")).toBe(overlay?.before);
          } else {
            expect(old).toBeNull();
            expect(proposed?.getAttribute("d")).toBe(overlay?.after);
          }
        } finally { doc.window.close(); }
      }
    }
    await client.close();
    await app!.close();
    port = 0;
    await start();
    expect((await (await get(pending.url)).text())).toContain("Review before and after");
    const next = await connect(await signInAssistant(owner), () => "accept");
    try {
      const advance = await call(next, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: LEVEL_SCRIPT("advance", "Saved later", 6000), reads: { levels: true } } });
      expect(await call(next, "bim_apply_output", (advance.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
      // #1401: a later level touches nothing this proposal changes or reads, so it stays approvable, rebased.
      expect(await (await get(pending.url)).text()).toContain('data-testid="approval-rebased"');
      // Someone moves a wall this proposal deletes: now it conflicts.
      const main = (await (await app!.models.host(modelId)).open(modelId))!;
      const headNow = await main.sequencer.head();
      const levelId = Object.values(headNow.elements).find((el) => el.kind === "level")!.id;
      expect(await main.sequencer.submit({
        idempotencyKey: "editor-moves-deleted-wall", baseRevision: headNow.revision, clientSessionId: "editor",
        actor: { id: "editor-person", name: "Editor person", kind: "human" },
        command: { type: "set_element_placement", elementId: "delete-wall", placement: { kind: "line", levelId, start: { x: 0, y: 900 }, end: { x: 2000, y: 900 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } } as never,
      })).toMatchObject({ status: "committed" });
      const stale = await get(pending.url);
      const staleText = await stale.text();
      expect(staleText).toContain('data-testid="approval-conflict"');
      expect(staleText).toContain("delete-wall");
      expect((await post(pending.url, { decision: "approve" }, owner)).status).toBe(409);
      expect((await post(pending.url, { decision: "return", note: "Stale review" }, owner)).status).toBe(409);
      expect((await app!.models.head(modelId))?.elements["delete-wall"]).toBeDefined();
      expect((await post(pending.url, { decision: "decline" }, owner)).status).toBe(200);
      expect((await (await get(pending.url)).text())).not.toContain('data-testid="approval-plan"');
    } finally { await next.close(); }
  } finally { await client.close(); }
}, 120_000);

test("#1401: an approval requires complete history on the requested branch", async () => {
  const review: ApprovalPlanEvidence = { format: "script-plan/v1", baseRevision: 10, touchedIds: ["wall"], plan: { panels: [], omitted: 0 } };
  const head = { modelId: "home~a", revision: 12 };
  const first = { revision: 11, elements: [{ id: "elsewhere" }] };
  const last = { revision: 12, elements: [] };
  for (const history of [null, [], [first], [last], [first, first], [first, last, last]]) {
    expect(await approvalStanding(review, head.modelId, head, async () => history)).toEqual({ state: "stale" });
  }
  expect(await approvalStanding(review, "home", head, async () => [first, last])).toEqual({ state: "stale" });
  expect(await approvalStanding(review, head.modelId, head, async () => [first, last])).toMatchObject({ state: "rebased" });
  expect(await approvalStanding(review, head.modelId, head, async () => [first, { ...last, removedIds: ["wall"] }])).toMatchObject({ state: "conflict", ids: ["wall"] });
});

test("#1401: a pending approval on a person's own branch names that branch and stays approvable while Main and another branch move", async () => {
  const owner = await signUp("branch-approver@example.test", "Branch approver");
  const modelId = await makeModel(owner, "Branch approval example");
  const client = await connect(await signInAssistant(owner), () => "accept");
  const elsewhere = await connect(await signInAssistant(owner), () => "accept");
  const reads = { levels: true, kinds: ["wall"] };
  const branchScript = (name: string) => `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.create(ctx, { name: ${JSON.stringify(name)}, from: "main" }); } });`;
  const wallScript = `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      ctx.edit({ type: "create_element", kind: "wall", elementId: "branch-wall", levelId, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 150 } });
    } });`;
  const land = async (who: Client, args: Body) => {
    const preview = await call(who, "bim_run_script", args);
    expect(preview).toMatchObject({ status: "previewed" });
    return call(who, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  };
  try {
    const started = await land(client, { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: branchScript("Architect A") } });
    expect(started).toMatchObject({ status: "saved", branch_result: "started" });
    const onA = `${modelId}~${(started.branch as { id: string }).id}`;
    // Creating a branch doesn't move the connection; the caller opts in with branch.
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: (started.branch as { id: string }).id, script: { reads, source: wallScript } });
    expect(preview).toMatchObject({ status: "previewed" });
    const args = (preview.apply_with as { args: Body }).args;
    expect(args).toMatchObject({ model_id: onA });
    const waiting = await call(client, "bim_apply_output", args);
    expect(waiting).toMatchObject({ status: "not_approved" });
    const id = String(waiting.message).match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
    if (!id) throw new Error(JSON.stringify(waiting));
    const approveDisabled = async () => {
      const doc = new JSDOM(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: owner } })).text());
      try {
        const text = doc.window.document.body.textContent ?? "";
        return { disabled: doc.window.document.querySelector<HTMLButtonElement>('button[value="approve"]')?.disabled, stale: text.includes("The saved revision changed since this proposal"), branchLink: doc.window.document.querySelector(`a[href*="?branch="]`) !== null };
      } finally { doc.window.close(); }
    };
    expect(await approveDisabled()).toEqual({ disabled: false, stale: false, branchLink: true });

    // Main moves, and another person's branch moves, while it waits.
    expect(await land(elsewhere, { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: LEVEL_SCRIPT("main-later", "Main later", 6000), reads: { levels: true } } })).toMatchObject({ status: "saved" });
    const other = await land(elsewhere, { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: branchScript("Engineer B") } });
    expect(other).toMatchObject({ status: "saved", branch_result: "started" });
    expect(await land(elsewhere, { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "Engineer B", script: { source: LEVEL_SCRIPT("b-later", "B later", 7000), reads: { levels: true } } })).toMatchObject({ status: "saved" });
    expect(await approveDisabled()).toEqual({ disabled: false, stale: false, branchLink: true });

    // Another writer lands disjoint work on the same branch: the card says it was rebased and stays approvable.
    expect(await land(elsewhere, { project_id: HOSTED_PROJECT_ID, model_id: onA, script: { source: LEVEL_SCRIPT("a-later", "A later", 8000), reads: { levels: true } } })).toMatchObject({ status: "saved" });
    expect(await approveDisabled()).toEqual({ disabled: false, stale: false, branchLink: true });
    const rebasedPage = await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: owner } })).text();
    expect(rebasedPage).toContain('data-testid="approval-rebased"');
    expect(rebasedPage).toMatch(/Rebased onto Rev \d+/);

    await approveOnPage(owner, id);
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "saved", rebased_from_revision: args.base_revision });

    // An overlapping change while a second card waits: a clear conflict, Approve off, and nothing lands.
    const moveScript = (y: number) => `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { levels: true, ids: ["branch-wall"] }, parameters: {}, run(ctx) {
        const levelId = ctx.model.levels()[0].id;
        ctx.edit({ type: "set_element_placement", elementId: "branch-wall", placement: { kind: "line", levelId, start: { x: 0, y: ${y} }, end: { x: 3000, y: ${y} }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } });
      } });`;
    const second = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: onA, script: { source: moveScript(900) } });
    expect(second).toMatchObject({ status: "previewed" });
    const secondArgs = (second.apply_with as { args: Body }).args;
    const secondWait = await call(client, "bim_apply_output", secondArgs);
    const secondId = String(secondWait.message).match(/\/approvals\/([0-9a-f-]{36})/)?.[1];
    if (!secondId) throw new Error(JSON.stringify(secondWait));
    // Someone in the editor moves the same wall on the branch.
    const branchLine = (await (await app!.models.host(modelId)).open(onA))!;
    const branchHead = await branchLine.sequencer.head();
    const levelId = Object.values(branchHead.elements).find((el) => el.kind === "level")!.id;
    const moved = await branchLine.sequencer.submit({
      idempotencyKey: "editor-moves-wall", baseRevision: branchHead.revision, clientSessionId: "editor",
      actor: { id: "editor-person", name: "Editor person", kind: "human" },
      command: { type: "set_element_placement", elementId: "branch-wall", placement: { kind: "line", levelId, start: { x: 0, y: 1800 }, end: { x: 3000, y: 1800 }, startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom" } } as never,
    });
    expect(moved.status).toBe("committed");
    const conflictPage = await (await fetch(`${base}/approvals/${secondId}`, { headers: { cookie: owner } })).text();
    expect(conflictPage).toContain('data-testid="approval-conflict"');
    const notice = new JSDOM(conflictPage).window.document;
    // The wall has no name or mark, so it is counted: a raw id means nothing to a person.
    expect(notice.querySelector('[data-testid="approval-conflict"]')?.textContent).toMatch(/^Another change saved after this preview touched the same item, so .* Nothing was saved from it\. /);
    expect(notice.querySelector('[data-testid="approve"]')).toBeNull();
    expect((await post(`/approvals/${secondId}`, { decision: "approve" }, owner)).status).toBe(409);
    const refused = await call(client, "bim_apply_output", secondArgs);
    expect(refused).toMatchObject({ status: "stale_preview" });
    expect(JSON.stringify(refused)).toContain("branch-wall");
    const [base0, branchId] = onA.split("~");
    const host = await app!.models.host(base0!);
    expect((await (await host.open(onA))!.sequencer.head()).elements["branch-wall"]).toBeDefined();
    expect((await app!.models.head(modelId)).elements["branch-wall"]).toBeUndefined();
    expect((await app!.models.head(modelId)).elements["main-later"]).toBeDefined();
    expect(branchId).toBeTruthy();
  } finally { await client.close(); await elsewhere.close(); }
}, 180_000);

test("#1402: the owner must opt into unattended development work and can revoke it", async () => {
  const owner = await signUp("rule-owner@example.test", "Rule owner");
  const editorEmail = "rule-editor@example.test";
  const editor = await signUp(editorEmail, "Rule editor");
  const modelId = await makeModel(owner, "Branch rule example");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: editorEmail, role: "edit" });
  const ownerClient = await connect(await signInAssistant(owner), () => "accept");
  const editorClient = await connect(await signInAssistant(editor), () => "accept");
  const wallScript = (id: string) => `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall"] }, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      ctx.edit({ type: "create_element", kind: "wall", elementId: ${JSON.stringify(id)}, levelId, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 150 } });
    } });`;
  const reads = { levels: true, kinds: ["wall"] };
  try {
    const preview = await call(editorClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: `import { defineScript, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.create(ctx, { name: "Editor work", from: "main" }); } });` } });
    const started = await call(editorClient, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(started).toMatchObject({ status: "saved", branch_result: "started" });
    const onBranch = `${modelId}~${(started.branch as { id: string }).id}`;

    // The accepted branch creation has an approval record even when answered in the assistant's box.
    const editorApprovals = async () => {
      const page = await fetch(`${base}/approvals`, { headers: { cookie: editor } });
      expect(page.status).toBe(200);
      return (await page.text()).match(/\/approvals\/[0-9a-f-]{36}(?=")/g) ?? [];
    };
    const created = await editorApprovals();
    expect(created).toHaveLength(1);

    // Creating a branch doesn't move the connection, so name the branch.
    const before = await call(editorClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: onBranch, script: { reads, source: wallScript("protected") } });
    expect(before).toMatchObject({ status: "previewed" });
    expect(before).not.toHaveProperty("lands_without_approval");
    const enable = await call(ownerClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: APPROVALS_SCRIPT("none") } });
    expect(enable).toMatchObject({ status: "previewed", approval: "ask_every_time" });
    expect(await call(ownerClient, "bim_apply_output", (enable.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });

    // A wall with a plan review: on Main it waits for the approvals page; on the editor's branch it lands.
    const wall = await call(editorClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: onBranch, script: { reads, source: wallScript("rule-wall") } });
    expect(wall).toMatchObject({ status: "previewed", lands_without_approval: true });
    const landed = await call(editorClient, "bim_apply_output", (wall.apply_with as { args: Body }).args);
    expect(landed).toMatchObject({ status: "saved", approved_by: "branch_rule" });
    expect(await editorApprovals()).toEqual(created);
    expect((await app!.models.headFor(modelId, onBranch))?.elements["rule-wall"]).toBeDefined();

    // An editor can't change the rule; the model's owner can.
    const editorTry = await call(editorClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: APPROVALS_SCRIPT("each_step") } });
    expect(editorTry).toMatchObject({ status: "previewed" });
    const refused = await call(editorClient, "bim_apply_output", (editorTry.apply_with as { args: Body }).args);
    expect(JSON.stringify(refused)).toContain("Only the model's owner");
    const ownerSet = await call(ownerClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: APPROVALS_SCRIPT("each_step") } });
    expect(await call(ownerClient, "bim_apply_output", (ownerSet.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });

    // Now the editor's next branch wall waits for a person.
    const next = await call(editorClient, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: onBranch, script: { reads, source: wallScript("rule-wall-2") } });
    expect(next).toMatchObject({ status: "previewed" });
    expect(next).not.toHaveProperty("lands_without_approval");
    const waiting = await call(editorClient, "bim_apply_output", (next.apply_with as { args: Body }).args);
    expect(waiting).toMatchObject({ status: "not_approved" });
    const waitingLink = String(waiting.message).match(/\/approvals\/[0-9a-f-]{36}/)?.[0];
    expect(waitingLink).toBeDefined();
    expect(created).not.toContain(waitingLink);
    expect(await editorApprovals()).toContain(waitingLink);
  } finally {
    await ownerClient.close();
    await editorClient.close();
  }
}, 240_000);

test("a collaborator's assistant finds both branches it made on a shared model, by name and id", async () => {
  const owner = await signUp("shared-owner@example.test", "Shared owner");
  const editorEmail = "shared-editor@example.test";
  const editor = await signUp(editorEmail, "Shared editor");
  const modelId = await makeModel(owner, "Shared branching example");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: editorEmail, role: "edit" });
  const client = await connect(await signInAssistant(editor), () => "accept");
  const branchScript = (name: string) => `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.create(ctx, { name: ${JSON.stringify(name)}, from: "main" }); } });`;
  const listScript = `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "report", reads: {}, parameters: {}, run(ctx) { ctx.report("list", branches.list(ctx)); } });`;
  try {
    const made: string[] = [];
    for (const name of ["Editor first", "Editor second"]) {
      const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: branchScript(name) } });
      expect(preview).toMatchObject({ status: "previewed" });
      const saved = await call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
      expect(saved).toMatchObject({ status: "saved", branch_result: "started" });
      made.push((saved.branch as { id: string }).id);
    }
    const listed = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: listScript } });
    const list = (listed.report as { label: string; value: { id: string; name: string }[] }[]).find((r) => r.label === "list")?.value ?? [];
    expect(list.map((b) => b.id)).toEqual(expect.arrayContaining(made));
    for (const target of ["Editor second", made[1]!]) {
      const read = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: target, script: { source: listScript } });
      expect(read).toMatchObject({ status: "reported" });
    }
    const summary = await call(client, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "Editor second" });
    expect(JSON.stringify(summary)).not.toMatch(/No branch|not found|isn't/i);
  } finally { await client.close(); }
}, 180_000);

test("after a collaborator branches twice from a session on their first branch, both people find both branches the same way", async () => {
  const ownerEmail = "nested-owner@example.test";
  const editorEmail = "nested-editor@example.test";
  const owner = await signUp(ownerEmail, "Nested owner");
  const editor = await signUp(editorEmail, "Nested editor");
  const outsider = await signUp("nested-outsider@example.test", "Nested outsider");
  const modelId = await makeModel(owner, "Nested branching example");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: editorEmail, role: "edit" });
  const editorAssistant = await connect(await signInAssistant(editor), () => "accept");
  const ownerAssistant = await connect(await signInAssistant(owner), () => "accept");
  const outsiderAssistant = await connect(await signInAssistant(outsider), () => "accept");
  // No `from`: the branch starts from whichever copy the run targets.
  const branchScript = (name: string) => `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.create(ctx, { name: ${JSON.stringify(name)} }); } });`;
  const listScript = `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "report", reads: {}, parameters: {}, run(ctx) { ctx.report("list", branches.list(ctx)); ctx.report("current", branches.current(ctx)); } });`;
  const sessions: AgentSession[] = [];
  try {
    const first = await call(editorAssistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: branchScript("Editor first") } });
    const firstSaved = await call(editorAssistant, "bim_apply_output", (first.apply_with as { args: Body }).args);
    expect(firstSaved).toMatchObject({ status: "saved", branch_result: "started" });
    const firstId = (firstSaved.branch as { id: string }).id;
    // The reported sequence: the session was on the first branch when it made the second.
    const second = await call(editorAssistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: firstId, script: { source: branchScript("Editor second") } });
    const secondSaved = await call(editorAssistant, "bim_apply_output", (second.apply_with as { args: Body }).args);
    expect(secondSaved).toMatchObject({ status: "saved", branch_result: "started" });
    const secondId = (secondSaved.branch as { id: string }).id;
    const expected = [
      { id: secondId, name: "Editor second", parentId: firstId },
      { id: firstId, name: "Editor first", parentId: null },
    ];

    for (const assistant of [editorAssistant, ownerAssistant]) {
      // branches.list on Main.
      const listed = await call(assistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: listScript } });
      const list = (listed.report as { label: string; value: { id: string; name: string; parentId: string | null }[] }[]).find((r) => r.label === "list")?.value ?? [];
      expect(list.map(({ id, name, parentId }) => ({ id, name, parentId }))).toEqual(expected);
      // bim_model_summary on Main lists both; the branch argument finds the second by name and by id.
      const onMain = await call(assistant, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId });
      expect((onMain.branches as { id: string }[]).map((b) => b.id)).toEqual([secondId, firstId]);
      for (const target of ["Editor second", secondId]) {
        const summary = await call(assistant, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: target });
        expect(summary).toMatchObject({ modelId: `${modelId}~${secondId}`, current_branch: { id: secondId, name: "Editor second" } });
        const read = await call(assistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: target, script: { source: listScript } });
        // A report from Main would also succeed. Check which copy the script actually ran on.
        expect(read).toMatchObject({ status: "reported" });
        expect(read.report).toContainEqual(expect.objectContaining({
          label: "current", value: expect.objectContaining({ id: secondId, name: "Editor second", parentId: firstId }),
        }));
      }
      // Making it again is refused by naming the branch the list shows, never a hidden one.
      const again = await call(assistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main", script: { source: branchScript("Editor second") } });
      expect(again).toMatchObject({ status: "has_issues" });
      expect(String(again.message)).toContain(`"Editor second" (${secondId}) is already open`);
    }

    // Main as each person's editor connection lists it: both branches, the second under the first.
    for (const [cookie, email] of [[owner, ownerEmail], [editor, editorEmail]] as const) {
      const person = (await app!.db.userByEmail(email))!;
      const session = await openMain(cookie, modelId, person);
      sessions.push(session);
      const answer = await session.request({ type: "branch_list" });
      if (answer.type !== "branches") throw new Error(JSON.stringify(answer));
      expect(answer.branches.map((b) => ({ id: b.branchId, name: b.name, parentId: b.parentBranchId ?? null }))).toEqual(expected);
    }

    // Someone the model isn't shared with sees neither branch.
    for (const target of [undefined, "Editor second", secondId]) {
      const summary = await call(outsiderAssistant, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId, ...(target ? { branch: target } : {}) });
      expect(summary.modelId).toBeUndefined();
      expect(summary.branches).toBeUndefined();
      for (const { id, name } of expected) {
        expect(JSON.stringify(summary)).not.toContain(name);
        expect(JSON.stringify(summary)).not.toContain(id);
      }
    }
  } finally {
    for (const session of sessions) await session.close();
    await editorAssistant.close(); await ownerAssistant.close(); await outsiderAssistant.close();
  }
}, 180_000);

test("exact private copy exports wait for approval and live only under their own revocable copy access", async () => {
  const ownerEmail = "main-owner@example.test";
  const authorEmail = "copy-author@example.test";
  const reviewerEmail = "copy-reviewer@example.test";
  const owner = await signUp(ownerEmail, "Main owner");
  const author = await signUp(authorEmail, "Copy author");
  const reviewer = await signUp(reviewerEmail, "Copy reviewer");
  const baseId = await makeModel(owner, "Example Workshop");
  await shareByInvitation(base, dataDir, { owner, recipient: author, modelId: baseId, email: authorEmail, role: "view" });
  await shareByInvitation(base, dataDir, { owner, recipient: reviewer, modelId: baseId, email: reviewerEmail, role: "view" });
  const principal = (await app!.db.userByEmail(authorEmail))!;
  const reviewAccount = (await app!.db.userByEmail(reviewerEmail))!;
  const main = await openMain(author, baseId, principal);
  const client = await connect(await signInAssistant(author));
  const visitor = await connect(await signInAssistant(reviewer));
  try {
    async function copy(name: string) {
      const answer = await main.lineageRequest({ type: "lineage_create", name, role: "private_option" });
      if (answer.type !== "lineage_saved") throw new Error(JSON.stringify(answer));
      return answer.lineage.id;
    }
    const branchId = await copy("Exact copy");
    const siblingId = await copy("Sibling copy");
    const modelId = `${baseId}~${branchId}`;
    const sibling = `${baseId}~${siblingId}`;
    const source = KIT_EXAMPLE_SOURCES["export-3d-object"]!;
    const exportsRoot = path.join(dataDir, "assistant-files", "copy-exports");
    const copyFiles = `/models/${baseId}/files?branch=${branchId}`;
    const fetchFor = (pathOrUrl: string, cookie: string) => fetch(new URL(pathOrUrl, base), { headers: { cookie } });
    const mainBefore = await app!.models.head(baseId);
    const before = (await app!.models.headFor(baseId, modelId))!;
    const preview = (target: string, scriptSource = source) => call(client, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id: target, script: { source: scriptSource, reads: { levels: true } },
    });
    const original = await call(client, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id: baseId, branch: branchId, script: { source, reads: { levels: true } },
    });
    expect(original).toMatchObject({
      status: "previewed", export_manifest: { destination: { model_id: modelId }, status: "pending_approval" },
      apply_with: { args: { model_id: modelId } },
    });
    expect(original.exported_files).toBeUndefined();
    await expect(readdir(exportsRoot)).rejects.toMatchObject({ code: "ENOENT" });
    const args = (original.apply_with as { args: Body }).args;
    const asked = call(client, "bim_apply_output", args);
    void asked.catch(() => {});
    const approvalId = await waitingApproval(author);
    expect(await asked).toMatchObject({ status: "not_approved" });
    expect((await app!.models.headFor(baseId, modelId))?.revision).toBe(before.revision);
    await expect(readdir(exportsRoot)).rejects.toMatchObject({ code: "ENOENT" });
    const card = await (await fetchFor(`/approvals/${approvalId}`, author)).text();
    expect(card).toContain("Exact copy");
    expect(card).toContain(`?branch=${branchId}`);
    expect(card).toContain("AHU-1.glb");
    expect((await post(`/approvals/${approvalId}`, { decision: "approve" }, owner)).status).toBe(404);
    await approveOnPage(author, approvalId);

    const twin = await preview(sibling);
    expect(twin.changes).toEqual(original.changes);
    expect(await call(client, "bim_apply_output", (twin.apply_with as { args: Body }).args)).toMatchObject({ status: "not_approved" });
    expect(await call(client, "bim_apply_output", { ...args, model_id: baseId })).not.toMatchObject({ status: "saved" });
    await expect(readdir(exportsRoot)).rejects.toMatchObject({ code: "ENOENT" });

    const saved = await call(client, "bim_apply_output", args);
    expect(saved).toMatchObject({ status: "saved", revision: before.revision + 1 });
    type Row = { download_url: string; file_name: string; target: string; revision: number; sha256: string };
    const generated = saved.exported_files as Row[];
    expect(generated).toHaveLength(3);
    const glb = generated.find((row) => row.target === "glb")!;
    expect(glb.revision).toBe(before.revision + 1);
    expect(glb.download_url).toContain(`/models/${baseId}/files/copy/${branchId}/`);
    const exportResponse = await fetchFor(glb.download_url, author);
    expect(exportResponse.status).toBe(200);
    expect(exportResponse.headers.get("content-disposition")).toContain('filename="AHU-1.glb"');
    expect(exportResponse.headers.get("etag")).toBe(`"${glb.sha256}"`);
    const bytes = Buffer.from(await exportResponse.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("glTF");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(glb.sha256);
    expect(await app!.db.files.of(baseId)).toEqual([]);
    expect(await app!.models.head(baseId)).toEqual(mainBefore);
    expect((await app!.models.headFor(baseId, sibling))?.revision).toBe(before.revision);
    expect((await fetchFor(glb.download_url, owner)).status).toBe(404);
    expect((await fetchFor(copyFiles, owner)).status).toBe(404);
    expect((await fetchFor(glb.download_url.replace(`/copy/${branchId}/`, `/copy/${siblingId}/`), author)).status).toBe(404);
    for (const scheme of ["light", "dark"] as const) {
      await app!.db.setColorScheme(principal.id, scheme);
      const html = await (await fetchFor(copyFiles, author)).text();
      expect(html).toContain(`data-mutiny-scheme="${scheme}"`);
      expect(html).toContain("Saved copy exports");
      expect(html).toContain("Exact copy");
      expect(html).toContain(new URL(glb.download_url).pathname);
    }
    expect((await (await fetchFor(`/models/${baseId}/files`, author)).text())).not.toContain(new URL(glb.download_url).pathname);
    expect(await call(client, "bim_apply_output", args)).not.toMatchObject({ status: "saved" });

    const sharePath = `/models/${baseId}/copy-access/${branchId}`;
    expect((await post(sharePath, { email: reviewerEmail, copy_access: "read" }, author)).status).toBe(303);
    expect((await fetchFor(glb.download_url, reviewer)).status).toBe(200);
    await app!.models.flush();
    const listedBefore = (await app!.db.accessTo(principal.id, baseId))?.model.updated_at;
    const readOnly = `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
        ctx.export({ target: "glb", scope: { kind: "model" }, label: "Read-only copy", fileName: "${"r".repeat(103)}.glb" });
      } });`;
    const direct = await call(visitor, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: readOnly, reads: {} } });
    expect(direct).toMatchObject({ status: "reported", exported_files: [expect.objectContaining({ revision: glb.revision })] });
    expect(direct.apply_with).toBeUndefined();
    const [download] = direct.exported_files as Row[];
    const readOnlyResponse = await fetchFor(download!.download_url, reviewer);
    expect(readOnlyResponse.status).toBe(200);
    expect(download!.file_name).toBe(`${"r".repeat(100)}.glb`);
    expect(readOnlyResponse.headers.get("content-disposition")).toContain(`filename="${download!.file_name}"`);
    const repeated = await call(visitor, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: readOnly, reads: {} } });
    expect((repeated.exported_files as Row[])[0]?.download_url).toBe(download!.download_url);
    // The base id with the copy named as the branch exports the same copy, under the same copy access.
    const byBranch = await call(visitor, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: baseId, branch: branchId, script: { source: readOnly, reads: {} } });
    expect(byBranch.export_note).toBeUndefined();
    expect(byBranch).toMatchObject({ status: "reported", exported_files: [expect.objectContaining({ revision: glb.revision })] });
    expect((byBranch.exported_files as Row[])[0]?.download_url).toBe(download!.download_url);
    expect(await app!.db.files.of(baseId)).toEqual([]);
    expect((await app!.db.accessTo(principal.id, baseId))?.model.updated_at).toBe(listedBefore);
    expect((await app!.models.headFor(baseId, modelId))?.revision).toBe(glb.revision);
    const viewerPreview = await call(visitor, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id: modelId,
      script: { source: LEVEL_SCRIPT("viewer-level", "Viewer cannot edit", 6000), reads: { levels: true } },
    });
    expect(viewerPreview.status).toBe("previewed");
    expect(await call(visitor, "bim_apply_output", (viewerPreview.apply_with as { args: Body }).args)).toMatchObject({ status: "not_approved" });
    expect((await post(sharePath, { email: reviewerEmail, copy_access: "edit" }, author)).status).toBe(303);
    const wall = `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
        ctx.edit({ type: "create_element", kind: "wall", elementId: "copy-review-wall", levelId: ctx.model.levels()[0].id, placement: { kind: "line", start: { x: 0, y: 12000 }, end: { x: 2000, y: 12000 } }, size: { thicknessMm: 150 } });
      } });`;
    const physical = await call(visitor, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: wall, reads: { levels: true } } });
    expect(physical).toMatchObject({ status: "previewed", changes: { creates: 1 } });
    const held = await call(visitor, "bim_apply_output", (physical.apply_with as { args: Body }).args);
    expect(held).toMatchObject({ status: "not_approved" });
    const reviewPath = new URL(String(held.message).match(/https?:\/\/[^ ]+\/approvals\/[0-9a-f-]{36}/)?.[0] ?? "", base).pathname;
    const stillShared = await fetchFor(reviewPath, reviewer);
    expect(stillShared.status).toBe(200);
    expect(await stillShared.text()).toContain('data-testid="approval-plan"');
    expect((await fetchFor(reviewPath, owner)).status).toBe(404);
    expect((await post(reviewPath, { decision: "return", note: "Check the route on this copy only." }, reviewer)).status).toBe(200);
    expect(await call(visitor, "bim_apply_output", (physical.apply_with as { args: Body }).args)).toMatchObject({ status: "revision_requested", review_feedback: { model_id: modelId, note: "Check the route on this copy only." } });
    const later = await call(visitor, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: wall.replace("copy-review-wall", "later-copy-wall"), reads: { levels: true } } });
    const wait = await call(visitor, "bim_apply_output", (later.apply_with as { args: Body }).args);
    const pendingReviewPath = new URL(String(wait.message).match(/https?:\/\/[^ ]+\/approvals\/[0-9a-f-]{36}/)?.[0] ?? "", base).pathname;
    expect(pendingReviewPath).not.toBe(reviewPath);
    expect((await post(sharePath, { recipient: reviewAccount.id, copy_access: "remove" }, author)).status).toBe(303);
    expect((await fetchFor(pendingReviewPath, reviewer)).status).toBe(404);
    expect((await post(pendingReviewPath, { decision: "return", note: "Lost copy grant" }, reviewer)).status).toBe(404);
    expect((await fetchFor(reviewPath, reviewer)).status).toBe(404);
    expect((await post(reviewPath, { decision: "approve" }, reviewer)).status).toBe(404);
    expect((await post(reviewPath, { decision: "return", note: "Lost copy grant" }, reviewer)).status).toBe(404);
    expect(await (await fetchFor("/api/hosted/approvals/waiting", reviewer)).json()).toEqual({ waiting: [] });
    expect(await (await fetchFor("/approvals", reviewer)).text()).not.toContain(reviewPath);
    expect((await fetchFor(download!.download_url, reviewer)).status).toBe(404);
    expect((await fetchFor(glb.download_url, reviewer)).status).toBe(404);
    expect((await fetchFor(copyFiles, reviewer)).status).toBe(404);
    expect((await fetchFor(`/models/${baseId}/files`, reviewer)).status).toBe(200);

    main.close();
    await visitor.close();
    await client.close();
    await app!.close();
    app = null;
    // Use a fresh loopback port to avoid reusing Node fetch's old keep-alive socket.
    // The stored artifact path itself must survive unchanged.
    port = 0;
    await start();
    const receiptPath = new URL(glb.download_url).pathname;
    const persisted = await fetchFor(receiptPath, author);
    expect(persisted.status).toBe(200);
    expect(Buffer.from(await persisted.arrayBuffer())).toEqual(bytes);
    expect((await app!.models.headFor(baseId, modelId))?.revision).toBe(glb.revision);
    expect((await fetchFor(receiptPath, reviewer)).status).toBe(404);
    expect(await app!.db.files.of(baseId)).toEqual([]);
  } finally { main.close(); await visitor.close(); await client.close(); }
}, 180_000);

test.each(["editor", "approvals page", "assistant"] as const)("the same level edit waits for one confirmation in the %s and changes only that level", async (surface) => {
  await app?.close();
  await start(10_000);
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelName = "Sample Warehouse";
  const modelId = await makeModel(cookie, modelName);
  const prompt = Promise.withResolvers<string>();
  const choice = Promise.withResolvers<"accept" | "decline">();
  const prompts: string[] = [];
  const client = await connect(await signInAssistant(cookie), surface === "assistant" ? (message) => {
    prompts.push(message);
    prompt.resolve(message);
    return choice.promise;
  } : undefined);

  try {
    const head = () => app?.models.head(modelId);
    const before = await head();
    if (!before) throw new Error("no model");
    const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
    expect(preview).toMatchObject({ status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 } });
    expect(await head()).toEqual(before);
    expect(prompts).toEqual([]);

    const applying = call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    void applying.catch(() => {});
    if (surface === "assistant") {
      expect(await Promise.race([prompt.promise, applying.then(() => { throw new Error("apply finished without asking the assistant's user"); })])).toContain(modelName);
      expect(await head()).toEqual(before);
      choice.resolve("accept");
    } else {
      const id = await waitingApproval(cookie);
      if (surface === "editor") await approveInEditor(cookie, modelId, modelName, id, async () => { expect(await head()).toEqual(before); });
      else {
        expect(await head()).toEqual(before);
        await approveOnPage(cookie, id);
      }
    }
    expect(await applying).toMatchObject({ status: "saved" });
    expect(prompts).toHaveLength(surface === "assistant" ? 1 : 0);
    const after = await head();
    if (!after) throw new Error("no saved model");
    expect(Number(after.revision)).toBe(Number(before.revision) + 1);
    expect(after.elements["level-2"]).toMatchObject({ id: "level-2", kind: "level", name: "Level 2", elevationMm: 4000 });
    const { "level-2": _created, ...others } = after.elements;
    expect({ ...after, revision: before.revision, elements: others }).toEqual(before);
  } finally {
    choice.resolve("decline");
    await client.close();
  }
}, 120_000);

test("the rooftop unit recipe through /mcp: reference, check, preview, then saved after the person approves", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const access = await signInAssistant(cookie);
  const asked: string[] = [];
  const client = await connect(access, (message) => (asked.push(message), "accept"));
  const rtu = starterScriptItems().find((s) => s.key === "starter.rooftop_unit");
  if (!rtu) throw new Error("no rooftop unit starter");
  const script = { source: rtu.source, reads: rtu.manifest.reads };

  const reference = await call(client, "bim_script_reference", { search: "rooftop unit" });
  expect(JSON.stringify(reference.hits)).toContain("Rooftop unit");
  expect((await call(client, "bim_script_reference", {})).script_machine).toEqual({ ready: true });
  expect(await call(client, "bim_check_output", { script })).toMatchObject({ status: "ok", findings: [] });

  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, script });
  expect(preview).toMatchObject({ status: "previewed", kind: "part_types" });
  expect(asked).toEqual([]);
  const args = { ...(preview.apply_with as { args: Body }).args, save_as: { key: "sample.rooftop_unit", name: "Rooftop unit", version: "1.0.0" } };
  const saved = await call(client, "bim_save_part_type", args);
  expect(saved).toMatchObject({ status: "saved", script: { key: "sample.rooftop_unit", result: "saved" } });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("Test Assistant");
  await client.close();
}, 120_000);

test("a layout script: preview changes nothing, apply waits for the person on the approvals page; view-only never lands", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const levels = async () => Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level").length;
  const client = await connect(await signInAssistant(sam));
  const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };

  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
  expect(preview).toMatchObject({ status: "previewed", kind: "edits", changes: { creates: 1, edits: 0, deletes: 0 } });
  expect(await levels()).toBe(1);
  // The script is sent once: the preview names it by id and doesn't send its text back.
  expect(JSON.stringify(preview)).not.toContain("defineScript");
  expect((preview.apply_with as { args: Body }).args.script).toEqual({ id: preview.script_id });

  const applying = call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const id = await waitingApproval(sam);
  expect(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: sam } })).text()).toContain("Sample Warehouse");
  // The list names the model, never its id.
  const listed = await (await fetch(`${base}/approvals`, { headers: { cookie: sam } })).text();
  expect(listed).toContain("1 new, 0 changed, 0 deleted, in “Sample Warehouse”");
  expect(listed).not.toContain(modelId);
  await post(`/approvals/${id}`, { decision: "approve" }, sam);
  expect(await applying).toMatchObject({ status: "saved" });
  // Approved while the assistant's call waited: once that call applied it, the page says so (not "applying it now" for good).
  const applied = await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: sam } })).text();
  expect(applied).toContain("Approved and applied by your assistant.");
  expect(applied).toContain(">Applied<");
  expect(applied).not.toContain("applying it now");
  expect(await levels()).toBe(2);
  expect((await app?.models.head(modelId))?.elements["level-2"]).toMatchObject({ kind: "level", name: "Level 2" });
  await client.close();

  const pat = await signUp("pat@example.com", "Pat Example");
  await shareByInvitation(base, dataDir, { owner: sam, recipient: pat, modelId, email: "pat@example.com", role: "view" });
  const asked: string[] = [];
  const viewer = await connect(await signInAssistant(pat), (message) => (asked.push(message), "accept"));
  const theirs = { source: LEVEL_SCRIPT("level-3", "Level 3", 8000), reads: { levels: true } };
  const viewed = await call(viewer, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: theirs });
  expect(viewed).toMatchObject({ status: "previewed" });
  const refused = await call(viewer, "bim_apply_output", (viewed.apply_with as { args: Body }).args);
  expect(JSON.stringify(refused)).toContain("view-only");
  expect(asked).toEqual([]);
  expect(await levels()).toBe(2);
  await viewer.close();
}, 120_000);

test("an apply waiting for approval answers pending with the approvals link in time, then lands once approved and reads back saved", async () => {
  await app?.close();
  // The approvals page would keep the call far longer than an assistant waits: the tool answers pending first.
  await start(60_000, 400);
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const before = (await app!.models.head(modelId))!;
  // The assistant shows an approval box but the person never answers there: it must not hold back the link.
  const access = await signInAssistant(sam);
  const client = await connect(access, () => new Promise<"accept">(() => {}));
  const script = { source: LEVEL_SCRIPT("level-later", "Level later", 4000), reads: { levels: true } };
  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
  const args = (preview.apply_with as { args: Body }).args;

  // Every answer comes in time: pending while the script is checked again, then pending on the person's approval.
  const send = async () => {
    const started = Date.now();
    const answer = await call(client, "bim_apply_output", args);
    expect(Date.now() - started).toBeLessThan(20_000);
    return answer;
  };
  let pending = await send();
  const applyId = pending.apply_id;
  for (let i = 0; i < 50 && pending.waiting_for === "checking"; i++) pending = await send();
  expect(pending).toMatchObject({ status: "pending", waiting_for: "approval", apply_id: applyId });
  const id = String(pending.approval_url).match(new RegExp(`^${base}/approvals/([0-9a-f-]{36})$`))?.[1];
  expect(id).toBeDefined();
  expect(await app!.models.head(modelId)).toEqual(before);
  // Sent again before anyone approved: the same request, still pending, and still nothing saved.
  expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "pending", apply_id: pending.apply_id, approval_url: pending.approval_url });
  expect(await app!.models.head(modelId)).toEqual(before);

  const waiting = await connect(access);
  try {
    expect(await call(waiting, "bim_apply_output", args)).toMatchObject({
      status: "pending", apply_id: applyId, approval_url: pending.approval_url,
    });
  } finally {
    await waiting.close();
  }

  await post(`/approvals/${id}`, { decision: "approve" }, sam);
  let read: Body = {};
  for (let i = 0; i < 50; i++) {
    read = await call(client, "bim_apply_output", args);
    if (read.status !== "pending") break;
  }
  expect(read).toMatchObject({ status: "saved", revision: before.revision + 1, apply_id: pending.apply_id });
  expect((await app!.models.head(modelId))?.elements["level-later"]).toMatchObject({ kind: "level", name: "Level later" });
  // Read again: the one save, never a second.
  expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "saved", revision: before.revision + 1 });
  expect((await app!.models.head(modelId))?.revision).toBe(before.revision + 1);
  const page = await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: sam } })).text();
  expect(page).toContain("Approved and applied by your assistant.");
  expect(page).not.toContain("applying it now");
  await client.close();

  // The transport may reconnect after receiving pending, with the same grant.
  // Read the original result rather than replaying the script on a newer head.
  const reconnected = await connect(access);
  try {
    expect(await call(reconnected, "bim_apply_output", args)).toMatchObject({
      status: "saved", revision: before.revision + 1, apply_id: applyId,
    });
    expect((await app!.models.head(modelId))?.revision).toBe(before.revision + 1);
  } finally {
    await reconnected.close();
  }

  // A second grant belonging to the same person cannot retrieve the receipt.
  const otherGrant = await connect(await signInAssistant(sam));
  try {
    let other = await call(otherGrant, "bim_apply_output", args);
    for (let i = 0; i < 50 && other.status === "pending"; i++) other = await call(otherGrant, "bim_apply_output", args);
    expect(other.status).not.toBe("pending");
    expect(other.apply_id).not.toBe(applyId);
    expect(other.status).not.toBe("saved");
  } finally {
    await otherGrant.close();
  }
}, 120_000);

/** Previews one new level in a fresh model, through an assistant whose box the test answers. */
async function boxFixture(approvalWaitMs: number, applyAnswerMs?: number) {
  await app?.close();
  await start(approvalWaitMs, applyAnswerMs);
  const cookie = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(cookie, "Sample Warehouse");
  const asked = Promise.withResolvers<void>();
  const box = Promise.withResolvers<BoxAnswer>();
  const client = await connect(await signInAssistant(cookie), () => (asked.resolve(), box.promise));
  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } } });
  expect(preview).toMatchObject({ status: "previewed" });
  const waiting = async () => ((await (await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie } })).json()) as { waiting: { id: string }[] }).waiting.map((w) => w.id);
  /** Answers after longer than a person needs to read it, then lets the server take the answer. */
  const answerBox = async (said: BoxAnswer) => {
    await asked.promise;
    await new Promise((r) => setTimeout(r, 1_700));
    box.resolve(said);
    await new Promise((r) => setTimeout(r, 300));
  };
  return { cookie, client, answerBox, waiting, args: (preview.apply_with as { args: Body }).args, head: async () => (await app!.models.head(modelId))! };
}

test("an apply whose approval box is closed without an answer still waits on the approvals page, and lands once approved there", async () => {
  const { cookie, client, answerBox, waiting, args, head } = await boxFixture(20_000);
  try {
    const before = await head();
    const applying = call(client, "bim_apply_output", args);
    void applying.catch(() => {});
    const id = await waitingApproval(cookie);
    await answerBox("cancel");
    expect(await waiting()).toEqual([id]);
    expect(await head()).toEqual(before);
    await approveOnPage(cookie, id);
    expect(await applying).toMatchObject({ status: "saved", revision: before.revision + 1 });
    expect((await head()).elements["level-2"]).toMatchObject({ kind: "level", name: "Level 2" });
  } finally { await client.close(); }
}, 120_000);

test("an apply declined in the approval box is the person's no: the page request closes and a later approval lands nothing", async () => {
  const { cookie, client, answerBox, waiting, args, head } = await boxFixture(20_000);
  try {
    const before = await head();
    const applying = call(client, "bim_apply_output", args);
    void applying.catch(() => {});
    const id = await waitingApproval(cookie);
    await answerBox("decline");
    expect(await applying).toMatchObject({ status: "not_approved", nothing_changed: true, message: expect.stringContaining("Sam Example declined it") });
    expect(await waiting()).toEqual([]);
    expect(await (await post(`/approvals/${id}`, { decision: "approve" }, cookie)).text()).toContain("You declined it. Nothing changed.");
    expect(await head()).toEqual(before);
  } finally { await client.close(); }
}, 120_000);

test("a box the assistant closes after the apply answered pending leaves the request open: the same call lands it once approved", async () => {
  const { cookie, client, answerBox, waiting, args, head } = await boxFixture(60_000, 8_000);
  try {
    const before = await head();
    // The box is up before the call stops waiting, as with the 40 s an assistant gets.
    const pending = await waitForApplyApproval(client, args);
    const id = String(pending.approval_url).split("/").at(-1)!;
    await answerBox("cancel");
    expect(await waiting()).toEqual([id]);
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "pending", waiting_for: "approval", apply_id: pending.apply_id });
    expect(await head()).toEqual(before);
    await approveOnPage(cookie, id);
    let read = await call(client, "bim_apply_output", args);
    for (let i = 0; i < 50 && read.status === "pending"; i++) read = await call(client, "bim_apply_output", args);
    expect(read).toMatchObject({ status: "saved", revision: before.revision + 1, apply_id: pending.apply_id });
  } finally { await client.close(); }
}, 120_000);

/** A slow script check can answer pending before there is a page to open. */
async function waitForApplyApproval(client: Client, args: Body): Promise<Body> {
  let pending = await call(client, "bim_apply_output", args);
  for (let i = 0; i < 50 && pending.waiting_for === "checking"; i++) pending = await call(client, "bim_apply_output", args);
  expect(pending).toMatchObject({ status: "pending", waiting_for: "approval" });
  return pending;
}

test("a request that goes stale while it waits says so on every notice, and its assistant is told to preview again", async () => {
  await app?.close();
  await start(60_000, 400);
  const owner = await signUp("stale-owner@example.test", "Owner");
  const modelId = await makeModel(owner, "Shared finish");
  const access = await signInAssistant(owner);
  const client = await connect(access);
  const poller = await connect(access);
  const wallWithFinish = (wall: string, y: number, color: string | null) => `import { defineScript, rendering } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      ${color ? `rendering.defineMaterial(ctx, { id: "project.shared_finish", name: "Shared finish", category: "finish", color: "${color}", roughness: 0.8 });` : ""}
      ctx.edit({ type: "create_element", kind: "wall", elementId: "${wall}", levelId, placement: { kind: "line", start: { x: 0, y: ${y} }, end: { x: 3000, y: ${y} } }, size: { thicknessMm: 150 } });
    } });`;
  const ask = async (source: string) => {
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source } });
    expect(preview).toMatchObject({ status: "previewed" });
    const args = (preview.apply_with as { args: Body }).args;
    const pending = await waitForApplyApproval(client, args);
    return { args, id: String(pending.approval_url).split("/").at(-1)! };
  };
  /** Sends the same apply until it ends, as an assistant does. */
  const ending = async (args: Body) => {
    let answer = await call(poller, "bim_apply_output", args);
    for (let i = 0; i < 80 && answer.status === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 250));
      answer = await call(poller, "bim_apply_output", args);
    }
    return answer;
  };
  const get = async (url: string) => (await fetch(`${base}${url}`, { headers: { cookie: owner } })).text();
  const waiting = async () => (JSON.parse(await get("/api/hosted/approvals/waiting")) as { waiting: { id: string; outdated?: string }[] }).waiting;
  try {
    // Three previews on one revision: two save the same project material, one doesn't.
    const first = await ask(wallWithFinish("wall-a", 0, "#cc3333"));
    const second = await ask(wallWithFinish("wall-b", 1500, "#3333cc"));
    const apart = await ask(wallWithFinish("wall-c", 3000, null));
    expect((await waiting()).filter((w) => w.outdated)).toEqual([]);
    expect(await get("/models")).toContain("Approve or decline it on the review page");
    await approveOnPage(owner, first.id);
    expect(await ending(first.args)).toMatchObject({ status: "saved" });
    const head = (await app!.models.head(modelId))!;

    // The person is told on the notices, the list and the review page.
    let shown = await waiting();
    for (let i = 0; i < 50 && !shown.some((w) => w.outdated); i++) { await new Promise((r) => setTimeout(r, 200)); shown = await waiting(); }
    expect(shown.filter((w) => w.outdated).map((w) => w.id)).toEqual([second.id]);
    const words = shown.find((w) => w.id === second.id)!.outdated!;
    expect(words).toBe("Another change saved after this preview touched the same item (Shared finish), so this request can't be approved any more. Nothing was saved from it. If you still need the change, ask your assistant for a new preview.");
    expect(await get("/approvals")).toContain("Out of date");
    for (const page of ["/models", "/approvals"]) {
      const dom = new JSDOM(await get(page));
      try {
        const notice = dom.window.document.querySelector(`form[action="/approvals/${second.id}"]`)!.closest('[data-testid="approval-notice"], li')!;
        expect(notice.textContent).toContain(words.replace(/\s+/g, " "));
        expect([...notice.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Dismiss"]);
        expect(notice.querySelector(`a[href="/approvals/${second.id}"]`)).not.toBeNull();
      } finally { dom.window.close(); }
    }

    // The assistant reading its pending apply learns it too.
    expect(await ending(second.args)).toMatchObject({ status: "stale_preview", code: "stale_base", current_revision: head.revision, nothing_changed: true, conflicting_element_ids: ["etype:material:PROJECT.SHARED_FINISH"], message: expect.stringContaining("Run bim_run_script again") });
    // Sent once more, the script runs again: still stale, and nobody is asked twice.
    expect(await ending(second.args)).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(await waiting()).toHaveLength(2);

    // Nothing became approvable, and the request that shares nothing still waits and lands.
    expect((await post(`/approvals/${second.id}`, { decision: "approve" }, owner)).status).toBe(409);
    expect(await app!.models.head(modelId)).toEqual(head);
    expect(await call(poller, "bim_apply_output", apart.args)).toMatchObject({ status: "pending", waiting_for: "approval" });
    expect((await post(`/approvals/${second.id}`, { decision: "decline" }, owner)).status).toBe(200);
    expect((await waiting()).map((w) => w.id)).toEqual([apart.id]);
    await approveOnPage(owner, apart.id);
    expect(await ending(apart.args)).toMatchObject({ status: "saved" });
    const end = (await app!.models.head(modelId))!;
    expect([end.elements["wall-a"], end.elements["wall-b"], end.elements["wall-c"]].map(Boolean)).toEqual([true, false, true]);
  } finally {
    await client.close();
    await poller.close();
  }
}, 120_000);

test("two different outside outputs with identical provenance never close each other as saved", async () => {
  await app?.close();
  await start(60_000, 400);
  const owner = await signUp("outside-owner@example.test", "Owner");
  const modelId = await makeModel(owner, "Outside edits");
  const head = (await app!.models.head(modelId))!;
  const levelId = Object.values(head.elements).find((e) => e.kind === "level")!.id;
  const client = await connect(await signInAssistant(owner));
  const ask = async (elementId: string, y: number) => {
    const label = "Add a wall";
    const command = { type: "create_element", kind: "wall", elementId, levelId, placement: { kind: "line", start: { x: 0, y }, end: { x: 3000, y } }, size: { thicknessMm: 150 } };
    const output = parseScriptOutput({ kind: "edits", label, steps: 1, batches: [{ type: "batch_edits", label, commands: [command] }] });
    const pending = await waitForApplyApproval(client, {
      project_id: HOSTED_PROJECT_ID, model_id: modelId, base_revision: head.revision, output, output_hash: outputHash(output),
      provenance: { script_hash: `sha256:${"a".repeat(64)}`, kit_version: "0.1.0", client: "outside" },
      label, steps: 1, changes: { creates: 1, edits: 0, deletes: 0 }, approval: "ask_every_time",
    });
    return String(pending.approval_url).split("/").at(-1)!;
  };
  try {
    const older = await ask("wall-left", 0);
    const newer = await ask("wall-right", 1500);
    expect(newer).not.toBe(older);
    await approveOnPage(owner, newer);
    for (let i = 0; i < 100 && (await app!.db.assistantApproval(newer))?.state === "approved"; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await app!.db.assistantApproval(newer)).toMatchObject({ state: "landed" });
    const after = (await app!.models.head(modelId))!;
    expect(after.elements["wall-right"]).toBeDefined();
    expect(after.elements["wall-left"]).toBeUndefined();
    const pressed = await post(`/approvals/${older}`, { decision: "approve" }, owner);
    expect(pressed.status).toBe(409);
    expect(await pressed.text()).toContain('data-testid="approval-stale"');
    expect(await app!.db.assistantApproval(older)).toMatchObject({ state: "waiting", outcome: null });
    await post(`/approvals/${older}`, { decision: "decline" }, owner);
  } finally { await client.close(); }
}, 120_000);

test("once a newer preview of the same script is saved, the older page says so with the revision and can't be approved", async () => {
  await app?.close();
  await start(60_000, 400);
  const owner = await signUp("again-owner@example.test", "Owner");
  const stranger = await signUp("again-stranger@example.test", "Stranger");
  const modelId = await makeModel(owner, "Previewed twice");
  const access = await signInAssistant(owner);
  const client = await connect(access);
  const poller = await connect(access);
  const script = (wall: string, y: number) => `import { defineScript, rendering } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
      const levelId = ctx.model.levels()[0].id;
      rendering.defineMaterial(ctx, { id: "project.shared_finish", name: "Shared finish", category: "finish", color: "#cc3333", roughness: 0.8 });
      ctx.edit({ type: "create_element", kind: "wall", elementId: "${wall}", levelId, placement: { kind: "line", start: { x: 0, y: ${y} }, end: { x: 3000, y: ${y} } }, size: { thicknessMm: 150 } });
    } });`;
  const ask = async (source: string) => {
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source } });
    expect(preview).toMatchObject({ status: "previewed" });
    const args = (preview.apply_with as { args: Body }).args;
    return { args, id: String((await waitForApplyApproval(client, args)).approval_url).split("/").at(-1)! };
  };
  const ending = async (args: Body) => {
    let answer = await call(poller, "bim_apply_output", args);
    for (let i = 0; i < 80 && answer.status === "pending"; i++) {
      await new Promise((r) => setTimeout(r, 250));
      answer = await call(poller, "bim_apply_output", args);
    }
    return answer;
  };
  const open = async (id: string, cookie = owner) => {
    const response = await fetch(`${base}/approvals/${id}`, { headers: { cookie } });
    return { status: response.status, document: new JSDOM(await response.text()).window.document };
  };
  const said = (document: Document, id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;
  try {
    const older = await ask(script("wall-mine", 0));
    const other = await ask(script("wall-other", 1500));
    // Another script saves first. The older page is out of date, and nothing of its own was saved.
    const first = await ask(script("wall-first", 3000));
    await approveOnPage(owner, first.id);
    expect(await ending(first.args)).toMatchObject({ status: "saved" });
    const outOfDate = (await open(older.id)).document;
    expect(said(outOfDate, "approval-conflict")).toContain("touched the same item (Shared finish)");
    expect(said(outOfDate, "approval-already-saved")).toBeUndefined();

    // The assistant previews the same script again, and that one is approved and saved.
    const newer = await ask(script("wall-mine", 0));
    expect(newer.id).not.toBe(older.id);
    await approveOnPage(owner, newer.id);
    const saved = await ending(newer.args);
    expect(saved).toMatchObject({ status: "saved", revision: expect.any(Number) });
    const head = (await app!.models.head(modelId))!;
    expect(head.revision).toBe(saved.revision);

    const words = `Already saved as Rev ${head.revision}, from a newer preview of the same script. There is nothing left to approve here.`;
    let page = await open(older.id);
    for (let i = 0; i < 50 && !said(page.document, "approval-already-saved"); i++) { await new Promise((r) => setTimeout(r, 100)); page = await open(older.id); }
    expect(said(page.document, "approval-already-saved")).toBe(words);
    expect(page.document.querySelector("form button[name=decision]")).toBeNull();
    expect(page.document.body.textContent).not.toContain("new preview.");
    // Pressing Approve on the page that was still open changes nothing and says the same.
    const pressed = await post(`/approvals/${older.id}`, { decision: "approve" }, owner);
    expect(said(new JSDOM(await pressed.text()).window.document, "approval-already-saved")).toBe(words);
    expect(await app!.models.head(modelId)).toEqual(head);

    // A different script that conflicts is still refused, and never reads as saved.
    const conflicting = (await open(other.id)).document;
    expect(said(conflicting, "approval-conflict")).toContain("Nothing was saved from it.");
    expect(said(conflicting, "approval-already-saved")).toBeUndefined();
    expect((await post(`/approvals/${other.id}`, { decision: "approve" }, owner)).status).toBe(409);
    expect(await app!.models.head(modelId)).toEqual(head);
    const left = await (await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie: owner } })).json() as { waiting: { id: string }[] };
    expect(left.waiting.map((w) => w.id)).toEqual([other.id]);

    // Nobody else learns anything from either page.
    for (const id of [older.id, newer.id]) {
      const hidden = await open(id, stranger);
      expect(hidden.status).toBe(404);
      expect(hidden.document.body.textContent).not.toContain("Already saved");
    }
  } finally {
    await client.close();
    await poller.close();
  }
}, 120_000);

test("a fresh transport replays saved creations and edits but checks a distinct branch preview", async () => {
  await app?.close();
  await start(60_000, 400);
  const owner = await signUp("owner@example.test", "Owner");
  const modelId = await makeModel(owner, "Branch reconnect");
  const access = await signInAssistant(owner);
  const client = await connect(access);
  const poller = await connect(access);
  const result = async (args: Body) => {
    let answer = await call(poller, "bim_apply_output", args);
    for (let i = 0; i < 50 && answer.status === "pending"; i++) answer = await call(poller, "bim_apply_output", args);
    return answer;
  };
  const previewArgs = async (branch: string, source: string) => {
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch, script: { source } });
    expect(preview.status).toBe("previewed");
    return (preview.apply_with as { args: Body }).args;
  };
  const apply = async (args: Body) => {
    const pending = await waitForApplyApproval(client, args);
    const request = await waitingApproval(owner);
    await post(`/approvals/${request}`, { decision: "approve" }, owner);
    const saved = await result(args);
    expect(saved).toMatchObject({ status: "saved", apply_id: pending.apply_id });
    return { saved, args };
  };
  try {
    const create = `import { defineScript, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
        branches.create(ctx, { name: "Review", from: "main" });
      } });`;
    const original = await previewArgs("main", create);
    const other = await previewArgs("main", create);
    expect(original.branch_creation_id).toEqual(expect.any(String));
    expect(other.branch_creation_id).toEqual(expect.any(String));
    expect(other.branch_creation_id).not.toBe(original.branch_creation_id);
    const created = await apply(original);
    expect(created.saved).toMatchObject({ action: "create", branch_result: "started" });
    const branch = (created.saved.branch as { id: string }).id;
    expect(await result(created.args)).toEqual(created.saved);
    // A second preview of identical source must check the live branch list.
    expect(await result(other)).toMatchObject({
      status: "refused", action: "create", nothing_changed: true, message: expect.stringContaining(`(${branch}) is already open`),
    });
    const summary = await call(client, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch: "main" });
    expect(summary.branches).toEqual([expect.objectContaining({ id: branch, name: "Review" })]);
    const copy = `${modelId}~${branch}`;
    const revision = (await app!.models.headFor(modelId, copy))!.revision;
    const edit = await apply(await previewArgs(branch, LEVEL_SCRIPT("only-on-copy", "Copy level", 4000)));
    expect(await call(poller, "bim_apply_output", edit.args)).toEqual(edit.saved);
    const savedCopy = await app!.models.headFor(modelId, copy);
    expect(savedCopy?.revision).toBe(revision + 1);
    expect(savedCopy?.elements["only-on-copy"]).toMatchObject({ kind: "level", name: "Copy level" });
    expect((await app!.models.head(modelId))?.elements["only-on-copy"]).toBeUndefined();
  } finally {
    await client.close();
    await poller.close();
  }
}, 120_000);

test("a pending apply cannot land after its assistant grant is revoked, even with later page approval", async () => {
  await app?.close();
  await start(60_000, 400);
  const email = "sam@example.com";
  const sam = await signUp(email, "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const before = await app!.models.head(modelId);
  const client = await connect(await signInAssistant(sam));
  try {
    const script = { source: LEVEL_SCRIPT("level-later", "Level later", 4000), reads: { levels: true } };
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
    const args = (preview.apply_with as { args: Body }).args;
    await waitForApplyApproval(client, args);
    const id = await waitingApproval(sam);
    const owner = (await app!.db.userByEmail(email))!;
    const [grant] = await app!.db.assistantGrantsOf(owner.id);
    expect((await post(`/connect/assistants/${grant!.id}/delete`, {}, sam)).status).toBe(200);
    expect(await app!.db.assistantGrantExists(grant!.id)).toBe(false);
    await post(`/approvals/${id}`, { decision: "approve" }, sam);
    for (let i = 0; i < 100 && (await app!.db.assistantApproval(id))?.state === "approved"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect((await app!.db.assistantApproval(id))?.state).toBe("failed");
    expect(await app!.models.head(modelId)).toEqual(before);
  } finally {
    await client.close();
  }
}, 120_000);

test("a deferred approval belongs to one exact selection preview and is marked applied only on its successful retry", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const model_id = "selection-demo";
  const owner = await app?.db.userByEmail("sam@example.com");
  if (!owner || !app) throw new Error("no owner");
  // This fixture tests the assistant, not the hosted model publication journal.
  await app.models.create(model_id, "blank");
  await app.db.createModel({ id: model_id, ownerId: owner.id, name: "Sample Warehouse" });
  const client = await connect(await signInAssistant(cookie));
  const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };
  const head = await app?.models.head(model_id);
  if (!head) throw new Error("no model");
  const level = Object.values(head.elements).find((e) => e.kind === "level");
  if (!level) throw new Error("no level");
  const context = { version: 1, project_id: HOSTED_PROJECT_ID, model_id, branch_id: null, revision: head.revision, element_ids: [level.id] };
  const run = (kind: "plan" | "3d") => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, script, selection_context: { ...context, view: { kind } } });
  const waiting = async () => {
    const response = await fetch(`${base}/api/hosted/approvals/waiting`, { headers: { cookie } });
    const result = await response.json() as { waiting: Array<{ id: string }> };
    return result.waiting.map((item) => item.id);
  };
  try {
    const first = await run("plan");
    const other = await run("3d");
    expect(first).toMatchObject({ status: "previewed", nothing_changed: true });
    expect(other).toMatchObject({ status: "previewed", nothing_changed: true });
    const firstArgs = (first.apply_with as { args: Body }).args;
    const otherArgs = (other.apply_with as { args: Body }).args;
    expect(otherArgs.output_hash).not.toBe(firstArgs.output_hash);
    expect(await call(client, "bim_apply_output", firstArgs)).toMatchObject({ status: "not_approved" });
    const [id] = await waiting();
    expect(id).toBeDefined();
    expect(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie } })).text()).toContain("Selection attached at Rev");
    await post(`/approvals/${id}`, { decision: "approve" }, cookie);
    expect(await call(client, "bim_apply_output", otherArgs)).toMatchObject({ status: "not_approved" });
    expect((await app?.models.head(model_id))?.revision).toBe(head.revision);
    const [otherId] = await waiting();
    expect(otherId).toBeDefined();
    expect(otherId).not.toBe(id);
    expect(await call(client, "bim_apply_output", firstArgs)).toMatchObject({ status: "saved" });
    expect(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie } })).text()).toContain("Approved and applied by your assistant.");
    expect((await app?.models.head(model_id))?.revision).toBe(head.revision + 1);
  } finally { await client.close(); }
}, 120_000);

test("a reconnected assistant can discover and follow namespace pages or open the remaining topics (#1439)", async () => {
  const access = await signInAssistant(await signUp("reference@example.com", "Reference Reader"));
  const tool = "bim_script_reference";
  const args = { namespace: "routes", search: "route a drain", target_add_ons: [] };
  const first = await connect(access);
  const page = await call(first, tool, args).finally(() => first.close());
  expect(page.next_offset).toEqual(expect.any(Number));

  const fresh = await connect(access);
  try {
    const { tools } = await fresh.listTools();
    const schema = tools.find(t => t.name === tool)?.inputSchema;
    expect(schema?.properties?.offset).toMatchObject({ type: "integer", minimum: 0 });
    expect(schema?.required ?? []).not.toContain("offset");
    // The remaining catalog may span several pages as more routes are documented.
    // A client that reconnected must reach every topic in the original order.
    const names: string[] = [];
    const functions = new Set<string>();
    let offset = page.next_offset as number;
    for (;;) {
      const next = await call(fresh, tool, { ...args, offset });
      expect(next).toMatchObject({ namespace: args.namespace, search: args.search });
      expect(Buffer.byteLength(JSON.stringify(next))).toBeLessThan(45_000);
      const entries = (next.functions as { name: string }[]).map(f => f.name);
      for (const name of entries) functions.add(name);
      names.push(...entries, ...((next.recipes ?? []) as { name: string }[]).map(r => r.name));
      if (next.next_offset === undefined) break;
      expect(next.next_offset).toBeGreaterThan(offset);
      expect(next.next_offset).toBe((page.next_offset as number) + names.length);
      offset = next.next_offset as number;
    }
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("routes.setBranchSystem");
    expect(names).toContain("Grade a vent header back to its stack");

    // A cached schema still exposes topic, so both clients can reach the same functions and recipes.
    expect(page.remaining_topics).toEqual(names);
    expect(page.read_more).toContain("topic");
    for (const topic of names) {
      expect(await call(fresh, tool, { topic, target_add_ons: args.target_add_ons })).toMatchObject({
        name: topic, kind: functions.has(topic) ? "function" : "recipe", example: expect.any(String),
      });
    }
  } finally { await fresh.close(); }
}, 120_000);

test("concurrent first calls after a restart keep both tool families through the next restart", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const access = await signInAssistant(sam);
  // Keep the MCP session across restarts without reusing a closed HTTP socket.
  const client = new Client({ name: "test-assistant", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), {
    requestInit: { headers: { authorization: `Bearer ${access}`, connection: "close" } },
  }));
  const tools = async () => {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools({ cursor });
      names.push(...page.tools.map((tool) => tool.name));
      cursor = page.nextCursor;
    } while (cursor);
    return names;
  };
  const restart = async () => {
    await app?.close();
    await start();
    if (!app) throw new Error("no app");
    return app;
  };
  try {
    const expected = ["bim_list_view_annotations", "bim_schedule_read"];
    const initial = await tools();
    for (const name of expected) expect(initial).not.toContain(name);

    const { db, server } = await restart();
    // Hold the first SQLite read until both enable requests have arrived.
    const bothPosted = new Promise<void>((resolve) => {
      let posts = 0;
      server.on("request", (req) => {
        if (req.method === "POST" && req.url === "/mcp" && ++posts === 2) setImmediate(resolve);
      });
    });
    const read = db.assistantSession;
    const save = db.saveAssistantSession;
    const reads = jest.fn(read).mockImplementationOnce(async (id) => {
      const row = await read(id);
      await bothPosted;
      return row;
    });
    // A slower first write must not overwrite the combined list.
    const saves = jest.fn(save).mockImplementationOnce(async (row) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await save(row);
    });
    // Not with a spy: a file with one builds the whole Showcase for itself (tools/jest/shared-showcase.js).
    Object.assign(db, { assistantSession: reads, saveAssistantSession: saves });
    const replies = await Promise.all(["drafting", "model"].map((family) => call(client, "bim_enable_pack", { family })));
    for (const reply of replies) expect(reply.message).toContain("Turned on");
    expect(await tools()).toEqual(expect.arrayContaining(expected));
    expect(reads).toHaveBeenCalledTimes(1);
    await restart();
    expect(await tools()).toEqual(expect.arrayContaining(expected));
  } finally {
    await client.close();
  }
}, 30_000);

test("after a restart the assistant's session carries on, with its family on, and an approval still lands", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const client = await connect(await signInAssistant(sam));
  expect(await call(client, "bim_enable_pack", { family: EDIT_FAMILY })).toMatchObject({ message: expect.stringContaining("Turned on") });
  const waiting = await call(client, "bim_create_level", { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 });
  expect(JSON.stringify(waiting)).toContain("awaiting_approval");
  const id = await waitingApproval(sam);

  await app?.close();
  await start();

  // The restart dropped the client's open connection; its next request (a new connection) finds the same session.
  const listed = await client.listTools().catch((err: unknown) => {
    if (!String(err).includes("fetch failed")) throw err;
    return client.listTools();
  });
  expect(listed.tools.map((t) => t.name)).toContain("bim_create_level");
  const page = await (await post(`/approvals/${id}`, { decision: "approve" }, sam)).text();
  expect(page).toContain("Approved and applied");
  expect(Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level")).toHaveLength(2);
  await client.close();
}, 120_000);

test("a previewed script lands by its id after a restart, in a new session, and only for the person who sent it", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const access = await signInAssistant(sam);
  const client = await connect(access, () => "accept");
  const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };
  const checked = await call(client, "bim_check_output", { script });
  expect(checked).toMatchObject({ status: "ok" });
  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { id: checked.script_id } });
  expect(preview).toMatchObject({ status: "previewed", script_id: checked.script_id });
  const args = (preview.apply_with as { args: Body }).args;
  expect(args.script).toEqual({ id: checked.script_id });
  await client.close().catch(() => undefined);

  await app?.close();
  await start();

  // Another person's assistant can't use the id, even on a model shared with them for editing.
  // The restart closed the connections this process keeps open to the app; the first request after it can pick one up and is sent again.
  const pat = await signUp("pat@example.com", "Pat Example").catch((err: unknown) => {
    if (!String(err).includes("fetch failed")) throw err;
    return signUp("pat@example.com", "Pat Example");
  });
  await shareByInvitation(base, dataDir, { owner: sam, recipient: pat, modelId, email: "pat@example.com", role: "edit" });
  const theirs = await connect(await signInAssistant(pat), () => "accept");
  expect(await call(theirs, "bim_apply_output", args)).toMatchObject({ status: "refused", message: expect.stringContaining("That preview has expired"), nothing_changed: true });
  await theirs.close();

  const again = await connect(access, () => "accept");
  expect(await call(again, "bim_apply_output", args)).toMatchObject({ status: "saved" });
  expect((await app?.models.head(modelId))?.elements["level-2"]).toMatchObject({ kind: "level", name: "Level 2" });
  await again.close();
}, 120_000);

test("an invited reviewer can read the shared change note but not its internal rationale, and unsharing ends the existing assistant's access", async () => {
  const authorEmail = "engineer@firm-a.example";
  const reviewerEmail = "coordinator@firm-b.example";
  const publicNote = "Moved the coordination datum above the beam.";
  const privateNote = "PILOT-INTERNAL-RATIONALE: Firm A is checking a field measurement.";
  const author = await signUp(authorEmail, "Firm A Engineer");
  const reviewer = await signUp(reviewerEmail, "Firm B Coordinator");
  const modelId = await makeModel(author, "Sample Coordination Building");
  const target = { project_id: HOSTED_PROJECT_ID, model_id: modelId };
  const authorAssistant = await connect(await signInAssistant(author), () => "accept");
  let reviewerAssistant: Client | undefined;
  try {
    const source = LEVEL_SCRIPT("coordination-datum", "Coordination datum", 4000)
      .replace("  run(ctx) {", "  run(ctx) {\n    ctx.note(" + JSON.stringify({ publicNote, privateNote }) + ");");
    const preview = await call(authorAssistant, "bim_run_script", { ...target, script: { source, reads: { levels: true } } });
    expect(preview).toMatchObject({ status: "previewed" });
    expect(JSON.stringify(preview)).not.toContain(privateNote);
    const applied = await call(authorAssistant, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied).toMatchObject({ status: "saved" });
    expect(JSON.stringify(applied)).not.toContain(privateNote);

    // Check what really landed, so a failed seed or dropped note cannot pass the privacy assertions.
    const head = await app?.models.head(modelId);
    const note = Object.values(head?.elements ?? {}).find((e) => e.kind === "determination" && e.determination.publicNote === publicNote);
    expect(note).toMatchObject({ kind: "determination", determination: { privateNote, publicNote } });

    reviewerAssistant = await connect(await signInAssistant(reviewer));
    expect(JSON.stringify(await call(reviewerAssistant, "bim_model_summary", target))).toContain("isn't in your account or shared with you");
    await shareByInvitation(base, dataDir, { owner: author, recipient: reviewer, modelId, email: reviewerEmail, role: "view" });

    const reads = { kinds: ["determination"] };
    const noteScript = (body: string) => [
      'import { defineScript } from "@permitzip/bim-script";',
      'export default defineScript({ kind: "layout", reads: { kinds: ["determination"] }, parameters: {},',
      '  run(ctx) {',
      body,
      '  }',
      '});',
    ].join("\n");
    const readSource = noteScript('ctx.report("notes", ctx.decisions.storybook({ key: "script.change_note", includePublicNotes: true, includePrivateNotes: true }).entries);');
    const summary = await call(reviewerAssistant, "bim_model_summary", target);
    expect(summary).toMatchObject({ provenance: { entries: [expect.objectContaining({ id: note?.id, hasPublicNote: true })] } });
    expect(JSON.stringify(summary)).not.toContain(privateNote);
    expect(JSON.stringify(summary.provenance)).not.toContain('"privateNote"');
    const viewed = await call(reviewerAssistant, "bim_run_script", { ...target, script: { source: readSource, reads } });
    expect(viewed).toMatchObject({ status: "reported", report: [
      { label: "notes", value: [expect.objectContaining({ id: note?.id, publicNote })] },
    ] });
    expect(JSON.stringify(viewed)).not.toContain(privateNote);
    expect(JSON.stringify(viewed.report)).not.toContain('"privateNote"');

    // A public decision with an internal-only note still counts as a decision.
    // Compare every public field, including titles and truncation metadata, after a warm read.
    const marker = "FIRM-A-ONLY-SECOND-MEASUREMENT";
    const decision = {
      subject: { kind: "model" }, key: "coordination.measurement", value: 4000, unit: "mm",
      reasoning: "Recorded against the datum.", decidedBy: "Engineer", privateNote: marker,
    };
    const saveSource = noteScript(`ctx.decisions.record(${JSON.stringify(decision)});`);
    const run = (client: Client, source: string) => call(client, "bim_run_script", { ...target, script: { source, reads } });
    const proposed = await run(authorAssistant, saveSource);
    expect(proposed).toMatchObject({ status: "previewed" });
    const saved = await call(authorAssistant, "bim_apply_output", (proposed.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    expect(JSON.stringify([proposed, saved])).not.toContain(marker);
    const firstPage = (includePrivateNotes: boolean) => noteScript(
      `ctx.report("notes", ctx.decisions.storybook({ limit: 1, includePublicNotes: true, includePrivateNotes: ${includePrivateNotes} }));`,
    );
    const indexSource = firstPage(true);
    const ownerIndex = await run(authorAssistant, indexSource);
    expect(ownerIndex).toMatchObject({ status: "reported", report: [{ label: "notes", value: {
      entries: [expect.objectContaining({ key: decision.key, privateNote: marker, hasPublicNote: false })],
    } }] });
    const publicIndex = await run(authorAssistant, firstPage(false));
    const external = await run(reviewerAssistant, indexSource);
    expect(external).toMatchObject({ status: "reported", report: [{ label: "notes", value: {
      returned: 1, total: 2, more: 1, entries: [expect.objectContaining({ key: decision.key, hasPublicNote: false })],
    } }] });
    expect(external.report).toEqual(publicIndex.report);
    const updated = await call(reviewerAssistant, "bim_model_summary", target);
    expect(updated).toMatchObject({ provenance: { entries: expect.arrayContaining([expect.objectContaining({ key: decision.key })]) } });
    const routes = ["/api/projects/" + modelId + "/building-model", "/models/" + modelId + "/files"];
    const open = (path: string) => fetch(base + path, { headers: { cookie: reviewer }, redirect: "manual" });
    for (const path of routes) {
      const response = await open(path);
      expect(response.status).toBe(200);
      const visible = JSON.stringify([response.url, Array.from(response.headers.entries()), await response.text(), updated, external]);
      for (const hidden of [marker, "PILOT-INTERNAL-RATIONALE"]) expect(visible).not.toContain(hidden);
    }

    const reviewerId = (await app?.db.userByEmail(reviewerEmail))?.id;
    expect(reviewerId).toBeTruthy();
    const removed = await post("/models/" + modelId + "/share/" + reviewerId + "/delete", {}, author);
    expect(removed.status).toBe(200);
    expect(await removed.text()).toContain("They no longer have access.");
    const denied = await call(reviewerAssistant, "bim_model_summary", target);
    expect(JSON.stringify(denied)).toContain("isn't in your account or shared with you");
    expect(denied.provenance).toBeUndefined();
    const deniedRun = await call(reviewerAssistant, "bim_run_script", { ...target, script: { source: readSource, reads } });
    expect(JSON.stringify(deniedRun)).toContain("isn't in your account or shared with you");
    expect(deniedRun.report).toBeUndefined();
    for (const path of routes) {
      const response = await open(path);
      expect([403, 404]).toContain(response.status);
      const body = await response.text();
      for (const hidden of [marker, publicNote, "Sample Coordination Building"]) expect(body).not.toContain(hidden);
    }
    const revoked = await run(reviewerAssistant, indexSource);
    expect(JSON.stringify(revoked)).toContain("isn't in your account or shared with you");
    expect(revoked.report).toBeUndefined();
    // Sharing never removed the underlying note or the owner's ability to read the model.
    const authorSummary = await call(authorAssistant, "bim_model_summary", target);
    expect(authorSummary).toMatchObject({ provenance: { entries: expect.arrayContaining([expect.objectContaining({ id: note?.id, privateNote })]) } });
    const internal = await call(authorAssistant, "bim_run_script", { ...target, script: { source: readSource, reads } });
    expect(internal).toMatchObject({ status: "reported", report: [{ label: "notes", value: [expect.objectContaining({ id: note?.id, privateNote, publicNote })] }] });
    expect((await app?.models.head(modelId))?.elements[note?.id ?? ""]).toMatchObject({ determination: { privateNote } });
  } finally {
    await Promise.all([authorAssistant.close(), reviewerAssistant?.close()]);
  }
}, 120_000);

test("only the hosted owner's assistant can read internal notes on an admitted saved copy after restart", async () => {
  const ownerEmail = "scope-owner@example.test";
  const memberEmail = "scope-member@example.test";
  const owner = await signUp(ownerEmail, "Example owner");
  const member = await signUp(memberEmail, "Example team member");
  confirmAddress(dataDir, memberEmail);
  const modelId = await makeModel(owner, "Synthetic note model");
  const ownerRow = (await app!.db.userByEmail(ownerEmail))!;
  const memberRow = (await app!.db.userByEmail(memberEmail))!;
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), { id: "review-team", name: "Named reviewers", ownerId: ownerRow.id, memberId: memberRow.id, modelId, role: "edit" });
  const ownerAssistant = await connect(await signInAssistant(owner), () => "accept");
  const memberAssistant = await connect(await signInAssistant(member));
  const privateNote = "EXAMPLE-NOTE-OWNER-SCOPE: Check this datum before release.";
  const publicNote = "Example change for review.";
  const open = (cookie: string, user: { id: string; display_name: string }) => AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId,
    actor: { id: user.id, kind: "human", name: user.display_name }, timeoutMs: 4000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
  const reads = { kinds: ["determination"] };
  const readSource = `import { defineScript } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { kinds: ["determination"] }, parameters: {}, run(ctx) {
      ctx.report("notes", ctx.decisions.storybook({ key: "script.change_note", includePublicNotes: true, includePrivateNotes: true }).entries);
    } });`;
  const summary = (client: Client, target: string) => call(client, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: target });
  const read = (client: Client, target: string) => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: target, script: { source: readSource, reads } });
  try {
    const noteSource = LEVEL_SCRIPT("example-datum", "Example datum", 3500)
      .replace("  run(ctx) {", "  run(ctx) {\n    ctx.note(" + JSON.stringify({ publicNote, privateNote }) + ");");
    const preview = await call(ownerAssistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: noteSource, reads: { levels: true } } });
    expect(await call(ownerAssistant, "bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
    expect((await app!.db.accessTo(memberRow.id, modelId))?.access).toBe("edit");
    expect(await summary(memberAssistant, modelId)).toMatchObject({ provenance: { entries: [expect.objectContaining({ hasPublicNote: true })] } });
    expect(JSON.stringify(await summary(memberAssistant, modelId))).not.toContain(privateNote);

    const ownerMain = await open(owner, ownerRow);
    const memberMain = await open(member, memberRow);
    let branchId: string;
    try {
      const named = await ownerMain.lineageRequest({ type: "lineage_create", name: "Owner review copy", role: "private_option" });
      if (named.type !== "lineage_saved") throw new Error(JSON.stringify(named));
      branchId = named.lineage.id;
      const memberOnly = await memberMain.lineageRequest({ type: "lineage_create", name: "Member review copy", role: "private_option" });
      if (memberOnly.type !== "lineage_saved") throw new Error(JSON.stringify(memberOnly));
      const forbidden = await summary(ownerAssistant, `${modelId}~${memberOnly.lineage.id}`);
      expect(forbidden.provenance).toBeUndefined();
      expect(JSON.stringify(forbidden)).not.toContain(privateNote);
    } finally { ownerMain.close(); memberMain.close(); }
    const copyId = `${modelId}~${branchId}`;
    const grantPath = `/models/${modelId}/copy-access/${branchId}`;
    expect((await post(grantPath, { email: memberEmail, copy_access: "edit" }, owner)).status).toBe(303);
    expect(await read(ownerAssistant, copyId)).toMatchObject({ status: "reported", report: [{ label: "notes", value: [expect.objectContaining({ privateNote, publicNote })] }] });
    expect(await summary(ownerAssistant, copyId)).toMatchObject({ provenance: { entries: [expect.objectContaining({ privateNote })] } });
    const masked = await read(memberAssistant, copyId);
    expect(masked).toMatchObject({ status: "reported", report: [{ label: "notes", value: [expect.objectContaining({ publicNote })] }] });
    expect(JSON.stringify(masked)).not.toContain(privateNote);
    const external = await call(ownerAssistant, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: copyId, script: { reads: {}, source: `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ctx.export({ target: "ifc", scope: { kind: "model" }, label: "External copy", fileName: "external-copy.ifc" }); } });` } });
    expect(external).toMatchObject({ status: "reported", exported_files: [expect.objectContaining({ target: "ifc" })] });
    const [{ download_url }] = external.exported_files as [{ download_url: string }];
    const file = await fetch(download_url, { headers: { cookie: owner } });
    expect(file.status).toBe(200);
    expect(await file.text()).not.toContain(privateNote);

    expect((await post(grantPath, { recipient: memberRow.id, copy_access: "remove" }, owner)).status).toBe(303);
    const removed = await read(memberAssistant, copyId);
    expect(removed.report).toBeUndefined();
    expect(JSON.stringify(removed)).not.toContain(privateNote);
    await app!.close();
    await start();
    // Same signed-in assistant session and same saved scope across a server restart.
    await ownerAssistant.listTools().catch((err: unknown) => {
      if (!String(err).includes("fetch failed")) throw err;
      return ownerAssistant.listTools();
    });
    expect(await summary(ownerAssistant, copyId)).toMatchObject({ provenance: { entries: [expect.objectContaining({ privateNote })] } });
    const [grant] = await app!.db.assistantGrantsOf(ownerRow.id);
    expect(grant).toBeDefined();
    const ended = await post(`/connect/assistants/${grant!.id}/delete`, {}, owner);
    expect(ended.status).toBe(200);
    await expect(summary(ownerAssistant, copyId)).rejects.toThrow();
  } finally { await Promise.all([ownerAssistant.close(), memberAssistant.close()]); }
});

test.each([
  { name: "lands the original preview on its branch", advance: "none" },
  // #1401: a later edit that touches nothing the preview changes or reads leaves the approval good: it lands, rebased.
  { name: "lands the original preview, rebased, after its branch moves elsewhere", advance: "disjoint" },
  { name: "refuses the original preview after its branch changes what it changes", advance: "overlap" },
] as const)("a deferred script approval across restarts: $name", async ({ advance }) => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const pat = await signUp("pat@example.com", "Pat Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const access = await signInAssistant(sam);
  const owner = await app!.db.userByEmail("sam@example.com");
  if (!owner) throw new Error("no model owner");
  const host = await app!.models.host(modelId);
  const mainBefore = await host.main.sequencer.head();
  // A new model requires review until its owner explicitly opts out.
  expect(branchApprovalsOf(mainBefore.settings)).toBe("each_step");
  const branch = await host.registry.create({ baseModelId: modelId, name: "Option A", baseRevision: mainBefore.revision, createdBy: owner.id });
  const other = await host.registry.create({ baseModelId: modelId, name: "Option B", baseRevision: mainBefore.revision, createdBy: owner.id });
  const branchHead = (requested: string) => app!.models.headFor(modelId, requested);
  const branchBefore = await branchHead(branch.modelId);
  const otherBefore = await branchHead(other.modelId);
  if (!branchBefore || !otherBefore) throw new Error("no options");

  // A read of healthz also lets the local fetch pool drop the closed connection.
  const restart = async () => {
    await app!.close();
    await start();
    const health = () => fetch(base + "/healthz");
    const ready = await health().catch((err: unknown) => {
      if (!String(err).includes("fetch failed")) throw err;
      return health();
    });
    expect(ready.status).toBe(200);
    await ready.json();
  };

  const script = { source: LEVEL_SCRIPT("approved-level", "Approved Level", 4200), reads: { levels: true } };
  const client = await connect(access);
  let args: Body;
  try {
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: branch.modelId, script });
    expect(preview).toMatchObject({
      status: "previewed", script_id: expect.any(String),
      changes: { creates: 1, edits: 0, deletes: 0 },
    });
    args = (preview.apply_with as { args: Body }).args;
    expect(args).toMatchObject({
      model_id: branch.modelId, base_revision: branchBefore.revision,
      script: { id: preview.script_id }, output_hash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    // Let the call return, even though no person has approved yet.
    expect(await call(client, "bim_apply_output", args)).toMatchObject({
      status: "not_approved", nothing_changed: true,
      message: expect.stringContaining("send exactly the same request again"),
    });
    expect(await branchHead(branch.modelId)).toEqual(branchBefore);
  } finally {
    await client.close();
  }
  const id = await waitingApproval(sam);
  const approvalUrl = "/approvals/" + id;

  await restart();
  // A second signed-in person cannot see the owner's pending request.
  const notTheirs = await fetch(base + approvalUrl, { headers: { cookie: pat } });
  expect(notTheirs.status).toBe(404);
  await notTheirs.text();
  const pending = await fetch(base + approvalUrl, { headers: { cookie: sam } });
  expect(pending.status).toBe(200);
  expect(await pending.text()).toContain("Sample Warehouse");
  const approval = await post(approvalUrl, { decision: "approve" }, sam);
  expect(approval.status).toBe(200);
  expect(await approval.text()).toContain("Tell your assistant to send it again");
  expect(await branchHead(branch.modelId)).toEqual(branchBefore);

  await restart();
  if (advance !== "none") {
    // A separate human edit advances the same branch before the assistant retries: elsewhere, or the very level the preview makes.
    const reloaded = await app!.models.host(modelId);
    const served = await reloaded.open(branch.modelId);
    if (!served) throw new Error("no option after restart");
    const levelId = advance === "overlap" ? "approved-level" : "human-level";
    expect(await served.sequencer.submit({
      idempotencyKey: "human-adds-another-level", baseRevision: branchBefore.revision,
      actor: { id: owner.id, name: owner.display_name, kind: "human" },
      command: { type: "create_level", levelId, name: "Human Level", elevationMm: 8000 },
    })).toMatchObject({ status: "committed" });
  }
  const beforeRetry = await branchHead(branch.modelId);
  const retry = await connect(access);
  try {
    const result = await call(retry, "bim_apply_output", args);
    if (advance === "overlap") {
      expect(result).toMatchObject({ nothing_changed: true });
      expect(["stale_preview", "refused", "stopped"]).toContain(result.status);
      expect(beforeRetry?.elements["approved-level"]).toMatchObject({ name: "Human Level" });
      expect(await branchHead(branch.modelId)).toEqual(beforeRetry);
    } else if (advance === "disjoint") {
      expect(result).toMatchObject({ status: "saved", rebased_from_revision: branchBefore.revision });
      const landed = await branchHead(branch.modelId);
      expect(landed?.elements["human-level"]).toMatchObject({ name: "Human Level" });
      expect(landed?.elements["approved-level"]).toMatchObject({ kind: "level", name: "Approved Level", elevationMm: 4200 });
    } else {
      expect(result).toMatchObject({ status: "saved" });
      const landed = await branchHead(branch.modelId);
      expect(landed?.revision).toBe(branchBefore.revision + 1);
      expect(landed?.elements["approved-level"]).toMatchObject({ kind: "level", name: "Approved Level", elevationMm: 4200 });
      const finished = await fetch(base + approvalUrl, { headers: { cookie: sam } });
      expect(await finished.text()).toContain("Approved and applied by your assistant.");
    }
  } finally {
    await retry.close();
  }
  expect(await app!.models.head(modelId)).toEqual(mainBefore);
  expect(await branchHead(other.modelId)).toEqual(otherBefore);
}, 120_000);

test("bim_run_script attaches inline MCP PNG image blocks for view, sheet and markup renders", async () => {
  const sam = await signUp("render-sam@example.com", "Render Sam");
  const modelId = await makeModel(sam, "Rendered Warehouse");
  const access = await signInAssistant(sam);
  const client = await connect(access);
  try {
    const source = `import { building, defineScript, documents, markups, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "view", "sheet", "viewport", "drawing_item"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]!.id;
    building.walls(ctx, {
      level,
      points: [
        { x: units.ft(0), y: units.ft(0) },
        { x: units.ft(20), y: units.ft(0) },
        { x: units.ft(20), y: units.ft(14) },
        { x: units.ft(0), y: units.ft(14) },
      ],
      closed: true,
      thickness: units.in(6),
      height: units.ft(10),
    });
    const plan = documents.planView(ctx, { name: "Level 1 Plan", level });
    const sheet = documents.sheet(ctx, { number: "A-101", name: "Floor Plan" });
    documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(250) });
    markups.callout(ctx, sheet, {
      at: { x: 250, y: 250 },
      text: "Verify clearance",
      color: "#dc2626",
    });
    documents.renderView(ctx, plan, { maxPx: 512 });
    markups.renderSheet(ctx, sheet, { maxPx: 512 });
  },
});`;
    const raw = await client.callTool({
      name: "bim_run_script",
      arguments: {
        project_id: HOSTED_PROJECT_ID,
        model_id: modelId,
        script: { source, reads: { levels: true, kinds: ["wall", "view", "sheet", "viewport", "drawing_item"] } },
      },
    });
    const content = (raw.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[];
    const textPart = content.find((c) => c.type === "text");
    expect(textPart?.text).toBeTruthy();
    const parsed = JSON.parse(textPart!.text!) as {
      status?: string;
      render_note?: string;
      rendered_images?: { kind: string; width_px: number; height_px: number }[];
    };
    if (parsed.status !== "previewed") throw new Error(`Expected previewed: ${JSON.stringify(parsed)}`);
    expect(parsed.status).toBe("previewed");
    expect(parsed.render_note).toBeUndefined();
    expect(parsed.rendered_images).toHaveLength(2);
    expect(parsed.rendered_images?.map((im) => im.kind)).toEqual(["view", "sheet"]);
    for (const im of parsed.rendered_images ?? []) {
      expect(im.width_px).toBeGreaterThan(0);
      expect(im.height_px).toBeGreaterThan(0);
    }
    const imageParts = content.filter((c) => c.type === "image");
    expect(imageParts).toHaveLength(2);
    for (const img of imageParts) {
      expect(img.mimeType).toBe("image/png");
      expect(typeof img.data).toBe("string");
      const bytes = Buffer.from(img.data ?? "", "base64");
      // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.length).toBeGreaterThan(500);
    }
  } finally {
    await client.close();
  }
}, 60_000);

function openMain(author: string, baseId: string, principal: { id: string; display_name: string }) {
  return AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId: baseId,
    actor: { id: principal.id, kind: "human", name: principal.display_name }, timeoutMs: 4000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie: author } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
}

// On busy workers the checks can outlast the MCP reply. Repeating the exact
// request joins the host's pending run, including its original approval.
async function mergeScriptCall(agent: Client, tool: "bim_run_script" | "bim_apply_output", args: Body) {
  let answer = await call(agent, tool, args);
  for (let poll = 0; answer.status === "pending" && poll < 80; poll++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    answer = await call(agent, tool, args);
  }
  return answer;
}

async function proposalFixture(initialRule?: BranchApprovals) {
  const email = "proposal-author@example.test";
  const author = await signUp(email, "Proposal author");
  const viewerEmail = "proposal-viewer@example.test";
  const viewer = await signUp(viewerEmail, "Proposal viewer");
  const baseId = await makeModel(author, "Workshop");
  await shareByInvitation(base, dataDir, { owner: author, recipient: viewer, modelId: baseId, email: viewerEmail, role: "view" });
  const principal = await app!.db.userByEmail(email);
  if (!principal) throw new Error("No signed-in owner");
  const access = await signInAssistant(author);
  const client = await connect(access);
  const setRule = async (rule: BranchApprovals) => {
    const preview = await mergeScriptCall(client, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id: baseId, branch: "main", script: { source: APPROVALS_SCRIPT(rule) },
    });
    expect(preview).toMatchObject({ status: "previewed", approval: "ask_every_time" });
    expect(preview).not.toHaveProperty("lands_without_approval");
    const args = (preview.apply_with as { args: Body }).args;
    expect(await mergeScriptCall(client, "bim_apply_output", args)).toMatchObject({ status: "not_approved" });
    await approveOnPage(author, await waitingApproval(author));
    expect(await mergeScriptCall(client, "bim_apply_output", args)).toMatchObject({ status: "saved" });
  };
  // Fork after the owner sets the rule so Main and the checked base revision agree.
  if (initialRule) await setRule(initialRule);
  const main = await openMain(author, baseId, principal);
  const made = await main.request({ type: "branch_create", name: "Option A" }).finally(() => main.close());
  if (made.type !== "branch_saved") throw new Error("No branch");
  const branchId = made.branch.branchId;
  const modelId = made.branch.modelId;
  const branch = await openMain(author, modelId, principal);
  // The editor's own merge requests, as its Propose merge dialog and Checklist send them.
  const merges = async (request: Body, status = 200) => {
    const response = await fetch(base + "/api/hosted/merges", {
      method: "POST", headers: { cookie: author, origin: base, "x-merge-user": principal.id, "content-type": "application/json" },
      body: JSON.stringify({ projectId: baseId, request }),
    });
    expect(response.status).toBe(status);
    return await response.json() as Body;
  };
  const listed = async () => (await merges({ action: "list" })).proposals as Body[];
  const viewerClient = await connect(await signInAssistant(viewer), () => "accept");
  return { author, principal, baseId, branchId, branch, modelId, merges, listed, client, viewerClient, access, setRule };
}

test.each([
  { rule: "none", revoke: false },
  { rule: "none_including_merges", revoke: true },
  { rule: "none_including_merges", revoke: false },
] as const)("hosted merge from an open source branch follows the owner's $rule rule (withdrawn: $revoke)", async ({ rule, revoke }) => {
  // Exercise the real model checks in process. Worker startup and pending
  // check receipts have their own coverage in hosted-checks-apart and below.
  await app?.close();
  app = createApp(config(port), {
    editor: false, scripts, approvalWaitMs: 1_500,
    storage: context => createLocalWebStorage(context, undefined, undefined,
      hostedChecks(async (model, { changedIds, ...options }) => mergeProposalChecks(model, changedIds, options))),
  });
  await app.listen();
  const { baseId, branchId, branch, modelId, listed, client, viewerClient, setRule } = await proposalFixture(rule);
  const run = (agent: Client, body: string) => mergeScriptCall(agent, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId,
    script: { source: `import { defineScript, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ${body} } });` } });
  const apply = (preview: Body) => mergeScriptCall(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const approve = "branches.approveMerge(ctx);";
  try {
    expect(await branch.edit({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 7200 },
      { idempotencyKey: "add-roof" })).toMatchObject({ status: "saved" });
    const before = await app!.models.head(baseId);
    if (rule === "none") {
      const preview = await run(client, approve);
      expect(preview).toMatchObject({ status: "previewed", approval: "ask_every_time" });
      expect(preview).not.toHaveProperty("lands_without_approval");
      expect(await apply(preview)).toMatchObject({ status: "not_approved" });
      expect(await app!.models.head(baseId)).toEqual(before);
      return;
    }

    if (revoke) {
      const stale = await run(client, approve);
      expect(stale).toMatchObject({ status: "previewed", lands_without_approval: true });
      await setRule("none");
      const revoked = await app!.models.head(baseId);
      expect(await apply(stale)).toMatchObject({ status: "stale_preview", nothing_changed: true });
      expect(await app!.models.head(baseId)).toEqual(revoked);
      expect(await listed()).toEqual([]);
      return;
    }

    const denied = await run(viewerClient, approve);
    expect(denied).toMatchObject({ status: "has_issues", nothing_changed: true });
    expect(denied).not.toHaveProperty("apply_with");
    const manual = await run(client, "branches.proposeMerge(ctx, { confirm: true });");
    expect(manual).toMatchObject({ status: "previewed", approval: "ask_every_time" });
    expect(manual).not.toHaveProperty("lands_without_approval");
    expect(await apply(manual)).toMatchObject({ status: "not_approved" });
    const proposal = await run(client, 'branches.proposeMerge(ctx, { summary: "Roof ready" });');
    expect(proposal).toMatchObject({ status: "previewed", lands_without_approval: true, nothing_changed: true });
    expect(await listed()).toEqual([]);
    expect(await apply(proposal)).toMatchObject({ status: "saved", action: "propose_merge", approved_by: "branch_rule" });
    const preview = await run(client, approve);
    expect(preview).toMatchObject({ status: "previewed", lands_without_approval: true, nothing_changed: true,
      merge: { branch: { id: branchId }, target: { id: null, name: "Main" } } });
    expect(await app!.models.head(baseId)).toEqual(before);
    expect(await apply(preview)).toMatchObject({ status: "saved", action: "approve_merge", approved_by: "branch_rule",
      branch_result: "merged", all_landed: true, branch: { id: branchId, state: "merged" } });
    expect(await app!.models.head(baseId)).toMatchObject({ revision: before.revision + 1, elements: { roof: { kind: "level", name: "Roof" } } });
    expect(await app!.models.changesSinceOn(baseId, baseId, before.revision)).toMatchObject([
      { actor: { kind: "agent" } },
    ]);
  } finally { branch.close(); await Promise.all([client.close(), viewerClient.close()]); }
}, 360_000);

test("a hosted merge preview shows the editor's findings before submission and distinguishes a repaired branch", async () => {
  const { branchId, branch, modelId, merges, listed, client, viewerClient } = await proposalFixture();
  const run = (agent: Client, step: "checks" | "propose") => call(agent, "bim_run_script", {
    project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: KIT_EXAMPLE_SOURCES["merge-proposal-checks"]! }, values: { step },
  });
  try {
    expect(await branch.edit({ type: "create_sheet", sheetId: "option-a-sheet", number: "A-102", name: "PLAN",
      fields: { client: "Sample Regional Transit Authority, Capital Programs and Facilities Design Division" } },
      { idempotencyKey: "option-a-sheet" })).toMatchObject({ status: "saved" });
    const comparison = await branch.mergeRequest({ type: "merge_preview" });
    if (comparison.type !== "merge_preview_result") throw new Error("No merge preview");
    const { branchName, baseRevision, branchHead, mainHead, parts } = comparison.preview;
    const preview = await run(client, "propose");
    expect(preview).toMatchObject({ status: "previewed", nothing_changed: true, approval: "ask_every_time",
      proposal: { branch_head: branchHead, target_head: mainHead, checks: expect.any(String),
        check_results: { revision: branchHead, scope: { model: "source", baseRevision, targetRevision: mainHead },
          complete: true, counts: { error: 1 }, top: [expect.objectContaining({ check: "sheet", rule: "title_block_overflow", sheet: "A-102" })] } } });
    const refused = await run(viewerClient, "propose");
    expect(refused).toMatchObject({ status: "has_issues", nothing_changed: true, message: expect.stringContaining("needs edit access") });
    expect(refused).not.toHaveProperty("proposal");
    expect(JSON.stringify(refused)).not.toContain("title_block_overflow");
    expect(await listed()).toEqual([]);

    // Submit from the editor and compare its findings with the previous script preview.
    const { id } = await merges({ action: "propose", body: { branchId, branchName, baseRevision, branchHead, mainHead, digests: parts.map(p => p.deltaDigest) } });
    const pull = (await merges({ action: "pullGet", id })).pull as Body;
    expect(pull.checks).toMatchObject((preview.proposal as { check_results: Body }).check_results);

    expect(await branch.edit({ type: "set_sheet_properties", sheetId: "option-a-sheet", fields: { client: "Sample" } },
      { idempotencyKey: "repair-sheet" })).toMatchObject({ status: "saved" });
    expect(await run(client, "checks")).toMatchObject({ status: "reported", report: [{ value: { proposals: [
      { id, sourceChanged: true, counts: { error: 1 }, checkedRevision: branchHead },
    ] } }] });
    expect(await run(client, "propose")).toMatchObject({ status: "previewed", nothing_changed: true,
      proposal: { refreshes: id, check_results: { revision: branchHead + 1, complete: true, total: 0, top: [] } } });
    expect((await merges({ action: "pullGet", id })).pull).toMatchObject({ branchHead });
  } finally { branch.close(); await Promise.all([client.close(), viewerClient.close()]); }
}, 180_000);

test("a proposal whose checks outlast the call answers pending, and the same call reads the one run or checks a newer save", async () => {
  await app?.close();
  await start(60_000, 1);
  const { modelId, branch, listed, client, viewerClient } = await proposalFixture();
  const level = (elevationMm: number, key: string) => branch.edit({ type: "create_level", levelId: key, name: `Level ${key}`, elevationMm }, { idempotencyKey: key });
  const propose = () => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { reads: {}, source:
    'import { defineScript, branches } from "@permitzip/bim-script"; export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.proposeMerge(ctx, { summary: "Ready" }); } });' } });
  const ended = async () => {
    for (;;) {
      const answer = await propose();
      if (answer.status !== "pending") return answer;
      await new Promise((later) => setTimeout(later, 200));
    }
  };
  try {
    expect(await level(3600, "annex-level")).toMatchObject({ status: "saved" });
    const pending = await propose();
    expect(pending).toMatchObject({ status: "pending", waiting_for: "branch_checks", run_id: expect.any(String) });
    expect(pending).not.toHaveProperty("apply_with");
    expect(await ended()).toMatchObject({ status: "previewed", run_id: pending.run_id, proposal: { check_results: { complete: true } } });

    // Saved after the checks were asked for: the answer is about the newer revision.
    expect(await propose()).toMatchObject({ status: "pending" });
    await new Promise((later) => setTimeout(later, 1_000));
    const saved = await level(7200, "attic-level");
    if (saved.status !== "saved") throw new Error("Not saved");
    expect(await ended()).toMatchObject({ status: "previewed", proposal: { branch_head: saved.revision, check_results: { revision: saved.revision, complete: true } } });
    expect(await listed()).toEqual([]);
  } finally { branch.close(); await Promise.all([client.close(), viewerClient.close()]); }
}, 180_000);

test.each([false, true])("a reconnected assistant reads one pending still from the same saved copy (later save: %s)", async changed => {
  await app?.close();
  await start(60_000, 1);
  const email = "still-owner@example.test";
  const owner = await signUp(email, "Still owner");
  const model = await makeModel(owner, "Example Pavilion");
  const main = await openMain(owner, model, (await app!.db.userByEmail(email))!);
  const levelId = Object.values(main.model().elements).find((e) => e.kind === "level")!.id;
  expect(await main.edit(commandSchema.parse({
    type: "create_element", kind: "wall", elementId: "wall", levelId,
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } }, size: { thicknessMm: 150, heightMm: 2500 },
  }), { idempotencyKey: "pavilion-wall" })).toMatchObject({ status: "saved" });
  const created = await main.lineageRequest({ type: "lineage_create", name: "Option", role: "private_option" }).finally(() => main.close());
  if (created.type !== "lineage_saved") throw new Error("No private copy");
  const branch = created.lineage.id;
  const target = { project_id: HOSTED_PROJECT_ID, model_id: model, branch };
  const source = `import { defineScript, rendering } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
      rendering.renderStill(ctx, { width: 64, height: 36, samples: 1, bounces: 1, lighting: "noon", label: "Pavilion", fileName: "pavilion.png" });
      ctx.report("View", "Pavilion");
    } });`;
  const access = await signInAssistant(owner);
  const first = await connect(access);
  const checked = await call(first, "bim_check_output", { ...target, script: { source, reads: {} } });
  expect(checked.script_id).toEqual(expect.any(String));
  const args = { ...target, script: { id: checked.script_id } };
  const pending = await call(first, "bim_run_script", args).finally(() => first.close());
  expect(pending).toMatchObject({ status: "pending", waiting_for: "rendering", run_id: expect.any(String) });
  expect(pending).not.toHaveProperty("report");
  // Wait for publication independently. The next call must read the finished job, even on a fresh transport.
  const page = async () => (await (await fetch(`${base}/models/${model}/files?branch=${branch}`, { headers: { cookie: owner } })).text());
  let files = await page();
  for (let i = 0; !files.includes('data-testid="model-file"') && i < 120; ++i) {
    await new Promise(resolve => setTimeout(resolve, 250));
    files = await page();
  }
  expect(files).toContain("Pavilion");
  expect(files.match(/data-testid="model-file"/g)).toHaveLength(1);
  const receipt = pending.resume_render as { revision: number };
  expect(receipt).toEqual({ run_id: pending.run_id, revision: expect.any(Number) });
  if (changed) {
    const copy = await openMain(owner, model + "~" + branch, (await app!.db.userByEmail(email))!);
    try {
      expect(await copy.edit({ type: "create_level", levelId: "upper", name: "Upper", elevationMm: 4000 },
        { idempotencyKey: "upper-level" })).toMatchObject({ status: "saved" });
    } finally {
      copy.close();
    }
  }
  const again = await connect(access);
  const reply = await again.callTool({ name: "bim_run_script", arguments: changed ? { ...args, resume_render: receipt } : args }).finally(() => again.close());
  const content = reply.content as { text?: string; data?: string }[];
  const result = JSON.parse(content[0]!.text!) as Body;
  expect(result).toMatchObject({
    still_preview: { image_index: 1, file_index: 1 },
    status: "reported", run_id: pending.run_id,
    ...(changed ? { revision: receipt.revision, current_revision: receipt.revision + 1 } : { report: [{ value: "Pavilion" }] }),
    exported_files: [{ target: "still", mime: "image/png", file_name: "pavilion.png" }],
  });
  const [file] = result.exported_files as { download_url: string; sha256: string }[];
  expect(file!.download_url).toContain(`/models/${model}/files/copy/${branch}/`);
  const bytes = Buffer.from(await (await fetch(file!.download_url, { headers: { cookie: owner } })).arrayBuffer());
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(file!.sha256);
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([64, 36]);
  expect(content.slice(1)).toEqual([{ type: "image", mimeType: "image/png", data: bytes.toString("base64") }]);
  expect(content[0]!.text).not.toContain(bytes.toString("base64"));
  expect((await page()).match(/data-testid="model-file"/g)).toHaveLength(1);
}, 120_000);

test("a reconnected assistant can finish an explicit proposal preview without sharing its other script runs", async () => {
  await app?.close();
  await start(60_000, 1);
  const { author, access, baseId, branchId, branch, listed, client, viewerClient } = await proposalFixture();
  const target = { project_id: HOSTED_PROJECT_ID, model_id: baseId, branch: branchId };
  const source = 'import { defineScript, branches } from "@permitzip/bim-script"; export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.proposeMerge(ctx, { summary: "New level" }); } });';
  const again = await connect(access);
  const otherGrant = await connect(await signInAssistant(author));
  try {
    expect(await branch.edit({ type: "create_level", levelId: "upper", name: "Upper", elevationMm: 3600 },
      { idempotencyKey: "upper-level" })).toMatchObject({ status: "saved" });
    const checked = await call(client, "bim_check_output", { ...target, script: { source, reads: {} } });
    expect(checked.script_id).toEqual(expect.any(String));
    const args = { ...target, script: { id: checked.script_id } };
    const pending = await call(client, "bim_run_script", args);
    expect(pending).toMatchObject({ status: "pending", waiting_for: "branch_checks", run_id: expect.any(String) });
    await client.close();
    const denied = await call(viewerClient, "bim_run_script", args);
    expect(denied).not.toHaveProperty("run_id");
    expect(denied).not.toHaveProperty("proposal");
    expect(denied).not.toHaveProperty("apply_with");
    const distinct = await call(otherGrant, "bim_run_script", args);
    expect(distinct).toMatchObject({ status: "pending", run_id: expect.any(String) });
    expect(distinct.run_id).not.toEqual(pending.run_id);
    const alternate = { ...args, clashes: false };
    const changed = await call(again, "bim_run_script", alternate);
    expect(changed).toMatchObject({ status: "pending", run_id: expect.any(String) });
    expect(changed.run_id).not.toEqual(pending.run_id);
    const next = await call(again, "bim_run_script", args);
    expect(next.run_id).toBe(pending.run_id);
    expect(pending).not.toHaveProperty("apply_with");
    const finish = async (first: Body, input: typeof args) => {
      let answer = first;
      while (answer.status === "pending") {
        await new Promise(resolve => setTimeout(resolve, 200));
        answer = await call(again, "bim_run_script", input);
      }
      return answer;
    };
    expect(await finish(next, args)).toMatchObject({ status: "previewed", approval: "ask_every_time", nothing_changed: true, run_id: pending.run_id, proposal: { check_results: { complete: true } } });
    // A source save since the comparison began needs another comparison, even for the same arguments.
    const saved = await branch.edit({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 7200 },
      { idempotencyKey: "roof-level" });
    if (saved.status !== "saved") throw new Error("Not saved");
    const later = await call(again, "bim_run_script", alternate);
    expect(later.run_id).not.toEqual(changed.run_id);
    expect(await finish(later, alternate)).toMatchObject({ status: "previewed", proposal: { branch_head: saved.revision,
      check_results: { revision: saved.revision, complete: true } } });
    expect(await listed()).toEqual([]);
  } finally { branch.close(); await Promise.all([client.close(), again.close(), otherGrant.close(), viewerClient.close()]); }
}, 180_000);

test("a review read by id answers pending while its checks run, and a poll after a newer save gives that revision's findings", async () => {
  await app?.close();
  await start(60_000, 1);
  const { baseId, branchId, branch, merges, client, viewerClient } = await proposalFixture();
  const level = (elevationMm: number, key: string) => branch.edit({ type: "create_level", levelId: key, name: `Level ${key}`, elevationMm }, { idempotencyKey: key });
  try {
    expect(await level(3600, "annex-level")).toMatchObject({ status: "saved" });
    const { id } = (await merges({ action: "pullCreate", branchId, title: "Add a level", body: "", draft: true, reviewerIds: [],
      branchHead: (await app!.models.headFor(baseId, branch.model().modelId))!.revision, mainHead: (await app!.models.head(baseId)).revision })).pull as { id: string };
    const read = () => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: baseId, script: { source:
      `import { defineScript, pullRequests } from "@permitzip/bim-script"; export default defineScript({ kind: "layout", reads: { pullRequests: "${id}" }, parameters: {}, run(ctx) {
        ctx.report("Checked", pullRequests.get(ctx)?.checks?.revision); } });` } });
    const ended = async () => {
      for (;;) {
        const answer = await read();
        if (answer.status !== "pending") return answer;
        await new Promise((later) => setTimeout(later, 200));
      }
    };
    let saved = await level(7200, "attic-level");
    if (saved.status !== "saved") throw new Error("Not saved");
    const pending = await read();
    expect(pending).toMatchObject({ status: "pending", waiting_for: "branch_checks", run_id: expect.any(String) });
    expect(await ended()).toMatchObject({ status: "reported", run_id: pending.run_id, report: [{ value: saved.revision }] });

    expect(await read()).toMatchObject({ status: "pending" });
    // Long enough for this small branch's run to end unread.
    await new Promise((later) => setTimeout(later, 5_000));
    saved = await level(10_800, "roof-level");
    if (saved.status !== "saved") throw new Error("Not saved");
    expect(await ended()).toMatchObject({ status: "reported", report: [{ value: saved.revision }] });
  } finally { branch.close(); await Promise.all([client.close(), viewerClient.close()]); }
}, 180_000);

test("an approved script saves the editor's merge proposal for the person, and only after approval each time", async () => {
  const { author, principal, baseId, branchId, branch, modelId, merges, listed, client, viewerClient } = await proposalFixture();
  const script = (body: string) => ({ reads: {}, source: `import { defineScript, branches } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ${body} } });` });
  const run = (agent: Client, body: string, model_id = modelId) => call(agent, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, script: script(body) });
  const propose = 'branches.proposeMerge(ctx, { summary: "Ready for review" });';
  const approve = async (args: Body) => {
    const waiting = await call(client, "bim_apply_output", args);
    expect(waiting).toMatchObject({ status: "not_approved" });
    await approveOnPage(author, String(waiting.message).match(/\/approvals\/([0-9a-f-]{36})/)![1]!);
    return call(client, "bim_apply_output", args);
  };
  try {
    expect(await branch.edit({ type: "create_level", levelId: "option-a-level", name: "Option A level", elevationMm: 3600 },
      { idempotencyKey: "option-a-level" })).toMatchObject({ status: "saved" });
    // Main's owner lets agent work on development branches land without a per-step approval.
    const rule = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: baseId, branch: "main", script: { source: APPROVALS_SCRIPT("none") } });
    expect(await approve((rule.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
    const control = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source: LEVEL_SCRIPT("rule-control", "Rule control", 7200) } });
    expect(control).toMatchObject({ status: "previewed", lands_without_approval: true });
    const mainBefore = await app!.models.head(baseId);
    const branchBefore = await app!.models.headFor(baseId, modelId);
    expect(await listed()).toEqual([]);
    // Other proposals may sit on branches this person can't review: no proposal read is not "none".
    const unread = await run(client, 'ctx.report("Current", branches.current(ctx));');
    expect(unread).toMatchObject({ status: "reported", report: [{ value: { id: branchId, name: "Option A" } }] });
    expect((unread.report as [{ value: Body }])[0].value).not.toHaveProperty("proposal");

    // The preview reads what the editor would propose and submits nothing, even under the branch rule.
    const preview = await run(client, propose);
    expect(preview).toMatchObject({
      status: "previewed", kind: "branch_action", branch_action: { action: "propose_merge", summary: "Ready for review" },
      approval: "ask_every_time", approval_reasons: ["Saving a proposal requires approval each time. This does not approve or apply the merge."],
      proposal: { branch: { id: branchId, name: "Option A" }, target: "Main", branch_head: branchBefore!.revision, target_head: mainBefore.revision,
        parts: [{ element_count: 1, delta_digest: expect.stringMatching(/^[0-9a-f]{64}$/) }], conflicts: [] },
      nothing_changed: true,
    });
    expect(preview).not.toHaveProperty("lands_without_approval");
    expect(preview.message).toContain("Nothing is submitted until the person approves it.");
    const args = (preview.apply_with as { args: Body }).args;
    expect(args).toMatchObject({ approval: "ask_every_time" });
    expect(await listed()).toEqual([]);
    expect(await app!.models.head(baseId)).toEqual(mainBefore);
    expect(await app!.models.headFor(baseId, modelId)).toEqual(branchBefore);

    // A viewer's assistant can't propose it, and nobody is asked.
    const refused = await run(viewerClient, propose);
    expect(refused).toMatchObject({ status: "has_issues", nothing_changed: true,
      message: "No proposal was made. Proposing “Option A” needs edit access to it and to Main. Ask the model's owner for access." });
    expect(refused.apply_with).toBeUndefined();
    expect(await listed()).toEqual([]);

    // The apply asks the person even though the branch rule allows unattended work; until then nothing is saved.
    const saved = await approve(args);
    expect(saved).toMatchObject({ status: "saved", kind: "branch_action", action: "propose_merge", branch_result: "proposed", refreshed: false,
      proposal_id: expect.any(String), message: expect.stringContaining("Nothing was approved or applied") });
    expect(saved.approved_by).not.toBe("branch_rule");
    const proposalId = saved.proposal_id as string;
    const proposals = await listed();
    expect(proposals).toEqual([expect.objectContaining({
      id: proposalId, branchId, branchName: "Option A", targetName: "Main", status: "open", proposedBy: principal.id,
      branchHead: branchBefore!.revision, mainHead: mainBefore.revision, parts: [expect.objectContaining({ elementCount: 1 })],
    })]);

    // The editor proposing the same heads finds the identical proposal: same id, refreshed.
    const previewed = await branch.mergeRequest({ type: "merge_preview" });
    if (previewed.type !== "merge_preview_result") throw new Error(JSON.stringify(previewed));
    const { branchName, baseRevision, branchHead, mainHead, parts } = previewed.preview;
    const pin = { branchId, branchName, baseRevision, branchHead, mainHead, digests: parts.map(p => p.deltaDigest) };
    expect(pin.digests).toEqual([(preview.proposal as { parts: { delta_digest: string }[] }).parts[0]!.delta_digest]);
    expect(await merges({ action: "propose", body: pin })).toEqual({ id: proposalId, refreshed: true });
    expect(await listed()).toEqual(proposals);

    // The assistant's proposal names the person, then the assistant acting for them.
    const agentAgain = await run(client, propose);
    expect(agentAgain).toMatchObject({ status: "previewed", proposal: { refreshes: proposalId } });
    const again = await approve((agentAgain.apply_with as { args: Body }).args);
    expect(again).toMatchObject({ status: "saved", branch_result: "proposed", proposal_id: proposalId, refreshed: true });
    expect(await listed()).toEqual(proposals);
    const pull = (await merges({ action: "pullGet", id: proposalId })).pull as Body;
    expect(pull).toMatchObject({ id: proposalId, author: { id: principal.id }, body: "Ready for review", status: "open",
      events: [{ kind: "opened", author: { id: principal.id }, agent: { name: "Test Assistant" }, body: "Ready for review" }] });

    // A script reads the waiting proposal on its branch.
    const read = await run(client, 'ctx.report("Current", branches.current(ctx)); ctx.report("List", branches.list(ctx));');
    const [current, list] = read.report as [{ value: Body }, { value: Body[] }];
    expect(current.value).toMatchObject({ id: branchId, proposal: { id: proposalId, state: "open", branchHead: branchBefore!.revision, mainHead: mainBefore.revision } });
    expect(list.value.find(b => b.id === branchId)).toMatchObject({ proposal: { id: proposalId, state: "open" } });
    const example = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId,
      script: { source: KIT_EXAMPLE_SOURCES["merge-proposal-checks"]! }, values: { step: "checks" } });
    expect(example).toMatchObject({ status: "reported", report: [{ label: "1 merge proposal", value: { proposals: [{ id: proposalId, branch: "Option A", branchHead: branchBefore!.revision, checkScope: { model: "source", baseRevision, targetRevision: mainHead }, summary: "Ready for review", checksComplete: expect.any(Boolean) }] } }] });
    const exampleProposal = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId,
      script: { source: KIT_EXAMPLE_SOURCES["merge-proposal-checks"]! }, values: { step: "propose" } });
    expect(exampleProposal).toMatchObject({ status: "previewed", approval: "ask_every_time", proposal: { target: "Main", refreshes: proposalId } });

    // Nothing landed on Main or changed the branch.
    expect(await app!.models.head(baseId)).toEqual(mainBefore);
    expect(await app!.models.headFor(baseId, modelId)).toEqual(branchBefore);

    // Main moves after a preview: the person is asked about the proposal as it stands now, and nothing is saved until then.
    const late = await run(client, propose);
    expect(late).toMatchObject({ status: "previewed", proposal: { target_head: mainBefore.revision } });
    const onMain = await openMain(author, baseId, principal);
    expect(await onMain.edit({ type: "create_level", levelId: "main-later", name: "Main later", elevationMm: 9000 },
      { idempotencyKey: "main-later" }).finally(() => onMain.close())).toMatchObject({ status: "saved" });
    const asked = await call(client, "bim_apply_output", (late.apply_with as { args: Body }).args);
    expect(asked).toMatchObject({ status: "not_approved" });
    const page = await (await fetch(base + String(asked.message).match(/\/approvals\/[0-9a-f-]{36}/)![0], { headers: { cookie: author } })).text();
    expect(page).toContain(`at Rev ${branchBefore!.revision} into Main at Rev ${mainBefore.revision + 1}`);
    expect(await listed()).toEqual(proposals);

    // Commenting promotes the proposal into a full pull request. The same
    // script must refresh its comparison without replacing the discussion.
    const discussed = (await merges({ action: "pullComment", id: proposalId, version: pull.version, body: "Keep this thread" })).pull as Body;
    const refresh = await run(client, 'branches.proposeMerge(ctx, { summary: "Updated comparison" });');
    expect(refresh).toMatchObject({ status: "previewed", approval: "ask_every_time", nothing_changed: true,
      proposal: { refreshes: proposalId, pull_version: discussed.version, target_head: mainBefore.revision + 1 } });
    expect((await merges({ action: "pullGet", id: proposalId })).pull).toMatchObject({ mainHead: mainBefore.revision });
    const refreshed = await approve((refresh.apply_with as { args: Body }).args);
    expect(refreshed).toMatchObject({ status: "saved", refreshed: true });
    const updated = (await merges({ action: "pullGet", id: proposalId })).pull as Body;
    expect(updated).toMatchObject({ id: proposalId, status: "open", body: "Ready for review", mainHead: mainBefore.revision + 1,
      checks: { revision: branchBefore!.revision, scope: { model: "source", baseRevision, targetRevision: mainBefore.revision + 1 },
        words: expect.stringContaining("Rebase and refresh") },
      canMerge: false, threads: [{ comments: [{ body: "Keep this thread" }] }] });
    expect((updated.events as Body[]).at(-1)).toMatchObject({ kind: "refreshed", agent: { name: "Test Assistant" },
      author: { id: principal.id }, body: expect.stringContaining("Updated comparison") });
    expect((await app!.models.head(baseId)).revision).toBe(mainBefore.revision + 1);
    expect(await app!.models.headFor(baseId, modelId)).toEqual(branchBefore);
  } finally { branch.close(); await Promise.all([client.close(), viewerClient.close()]); }
}, 180_000);

test("hosted consent for a nested copy respects a parent's read grant withdrawn after checkout", async () => {
  const ownerEmail = "review-owner@example.test";
  const editorEmail = "review-editor@example.test";
  const owner = await signUp(ownerEmail, "Review owner");
  const editor = await signUp(editorEmail, "Review editor");
  const baseId = await makeModel(owner, "Workshop");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId: baseId, email: editorEmail, role: "edit" });
  const principal = (await app!.db.userByEmail(ownerEmail))!;
  const editorRow = (await app!.db.userByEmail(editorEmail))!;
  const main = await openMain(owner, baseId, principal);
  const copy = async (name: string, from?: string) => {
    const created = await main.lineageRequest({ type: "lineage_create", name, role: "private_option", ...(from ? { from } : {}) });
    if (created.type !== "lineage_saved") throw new Error(JSON.stringify(created));
    return created.lineage.id;
  };
  const prompts: string[] = [];
  const guest = await connect(await signInAssistant(editor), message => (prompts.push(message), "accept"));
  const control = await connect(await signInAssistant(owner));
  try {
    const parent = await copy("Restricted coordination");
    const child = await copy("Supply", parent);
    const childModel = baseId + "~" + child;
    const supply = await openMain(owner, childModel, principal);
    expect(await supply.edit({ type: "create_level", levelId: "supply-level", name: "Supply level", elevationMm: 3000 },
      { idempotencyKey: "supply-level" }).finally(() => supply.close())).toMatchObject({ status: "saved" });
    const parentModel = baseId + "~" + parent;
    const share = (id: string, data: Record<string, string>) => post("/models/" + baseId + "/copy-access/" + id, data, owner);
    expect((await share(parent, { email: editorEmail, copy_access: "read" })).status).toBe(303);
    expect((await share(child, { email: editorEmail, copy_access: "edit" })).status).toBe(303);
    const heads = () => Promise.all([app!.models.head(baseId), app!.models.headFor(baseId, parentModel), app!.models.headFor(baseId, childModel)]);
    const before = await heads();
    const run = (client: Client, model_id: string, body: string) => call(client, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id,
      script: { reads: {}, source: `import { defineScript, branches } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { ${body} } });` },
    });
    const propose = 'branches.proposeMerge(ctx, { summary: "Ready for review" });';
    const checkout = await run(guest, baseId, 'branches.checkout(ctx, { target: "Supply" });');
    expect(checkout).toMatchObject({ status: "previewed" });
    expect(await call(guest, "bim_apply_output", (checkout.apply_with as { args: Body }).args)).toMatchObject({ branch_result: "checked_out" });
    // Like the editor, proposing into the parent needs edit access to it. A visible parent is named.
    const visible = await run(guest, baseId, propose);
    expect(visible).toMatchObject({ status: "has_issues", nothing_changed: true,
      message: "No proposal was made. Proposing “Supply” needs edit access to it and to “Restricted coordination”. Ask the model's owner for access." });
    expect(visible.apply_with).toBeUndefined();
    expect((await share(parent, { recipient: editorRow.id, copy_access: "remove" })).status).toBe(303);
    prompts.length = 0;
    const read = await run(guest, baseId, 'ctx.report("Current", branches.current(ctx)); ctx.report("List", branches.list(ctx));');
    expect(read).toMatchObject({ status: "reported", report: [{ value: { id: child, name: "Supply" } }, { value: [] }] });
    expect(JSON.stringify(read)).not.toContain("Restricted coordination");
    const refused = await run(guest, baseId, propose);
    expect(refused).toMatchObject({ status: "has_issues", nothing_changed: true, message: expect.stringContaining("its parent") });
    for (const needle of ["Restricted coordination", parent, "to Main", "into Main"]) expect(JSON.stringify(refused)).not.toContain(needle);
    expect(refused.apply_with).toBeUndefined();
    expect(refused.proposal_id).toBeUndefined();
    expect(prompts).toEqual([]);
    expect(await run(control, childModel, propose)).toMatchObject({ status: "previewed", proposal: { target: "Restricted coordination" } });
    expect(await heads()).toEqual(before);
  } finally { main.close(); await Promise.all([guest.close(), control.close()]); }
}, 120_000);

test("a branch a person can't see, or no longer sees, reads like a name no branch has", async () => {
  const ownerEmail = "names-owner@example.test";
  const editorEmail = "names-editor@example.test";
  const owner = await signUp(ownerEmail, "Names owner");
  const editor = await signUp(editorEmail, "Names editor");
  const stranger = await signUp("names-stranger@example.test", "Names stranger");
  const modelId = await makeModel(owner, "Workshop");
  await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: editorEmail, role: "edit" });
  const editorRow = (await app!.db.userByEmail(editorEmail))!;
  const main = await openMain(owner, modelId, (await app!.db.userByEmail(ownerEmail))!);
  const made = await main.lineageRequest({ type: "lineage_create", name: "Private study", role: "private_option" }).finally(() => main.close());
  if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
  const { id } = made.lineage;
  const share = (data: Record<string, string>) => post(`/models/${modelId}/copy-access/${id}`, data, owner);
  const [ownerClient, editorClient, strangerClient] = await Promise.all([owner, editor, stranger].map(async (cookie) => connect(await signInAssistant(cookie))));
  if (!ownerClient || !editorClient || !strangerClient) throw new Error("not signed in");
  const named = (client: Client, branch: string) => call(client, "bim_model_summary", { project_id: HOSTED_PROJECT_ID, model_id: modelId, branch });
  const unknown = (branch: string) => ({ message: `No hosted branch "${branch}" found. No open hosted branches exist on this model yet. Pass "main" to target Main.` });
  try {
    expect(await named(ownerClient, "Private study")).toMatchObject({ current_branch: { id } });
    for (const name of ["Private study", id, "No such branch"]) expect(await named(editorClient, name)).toEqual(unknown(name));

    expect((await share({ email: editorEmail, copy_access: "read" })).status).toBe(303);
    expect(await named(editorClient, "Private study")).toMatchObject({ current_branch: { id } });
    expect((await share({ recipient: editorRow.id, copy_access: "remove" })).status).toBe(303);
    expect(await named(editorClient, "Private study")).toEqual(unknown("Private study"));

    // Without the model, the branch isn't looked for at all. The same once access to it ends mid-session.
    const refused = await named(strangerClient, "Private study");
    expect(refused).toEqual({ message: expect.stringContaining("The model server refused access") });
    expect(await named(strangerClient, "No such branch")).toEqual(refused);
    expect((await post(`/models/${modelId}/share/${editorRow.id}/delete`, {}, owner)).ok).toBe(true);
    expect(await named(editorClient, "Private study")).toEqual(refused);
  } finally { await Promise.all([ownerClient.close(), editorClient.close(), strangerClient.close()]); }
}, 120_000);

test("CLI saves only to the approved copy or explicitly authorized Main", async () => {
  const email = "cli@example.test";
  const author = await signUp(email, "CLI owner");
  const baseId = await makeModel(author, "Workshop");
  const principal = await app?.db.userByEmail(email);
  if (!app || !principal) throw new Error("No signed-in owner");
  const main = await openMain(author, baseId, principal);
  const copy = await main.lineageRequest({ type: "lineage_create", name: "Review", role: "private_option" }).finally(() => main.close());
  if (copy.type !== "lineage_saved") throw new Error("No copy");
  const branch = copy.lineage.id;
  for (const onMain of [false, true]) {
    const target = onMain ? baseId : `${baseId}~${branch}`;
    const access = await signInAssistant(author, (onMain ? "cli:member:" : "cli:branch:") + target);
    const id = onMain ? "main-level" : "copy-level";
    const file = path.join(dataDir, "level.ts");
    await writeFile(file, LEVEL_SCRIPT(id, id, onMain ? 5000 : 4000));
    const flags = onMain ? ["--main"] : ["--branch", branch];
    const run = () => cli(access, "run", file, "--model", baseId, ...flags, "--apply");
    // execFile also rejects on startup and transport failures. Distinguish those from a refusal
    // without printing stderr, which can contain the server address or private data.
    const failure = await run().then(() => null, (error: unknown) => error);
    if (failure && typeof failure === "object" && "stdout" in failure && failure.stdout === "") {
      const stderr = "stderr" in failure && typeof failure.stderr === "string" ? failure.stderr : "";
      const step = stderr.includes("Review the proposed change at") ? "after preview" : "before the approval prompt";
      const reason = stderr.includes("timed out") ? "timeout"
        : stderr.includes("Cannot read the CLI account") ? "account request failed"
        : stderr.includes("Unexpected response") ? "unexpected response"
        // The CLI writes these lines from safe facts only: a code or an HTTP status, never a message or address.
        : /^(?:Remote command failed|File operation failed|Could not parse the input).*$/m.exec(stderr)?.[0] ?? "no JSON output";
      throw new Error(`CLI on ${onMain ? "Main" : "the copy"} failed ${step}: ${reason}`);
    }
    expect(failure).toMatchObject({ code: 1, stdout: expect.stringContaining("not_approved") });
    expect((await app.models.headFor(baseId, target))?.elements[id]).toBeUndefined();
    await approveOnPage(author, await waitingApproval(author));
    expect(await run()).toMatchObject({ status: "saved" });
    expect((await app.models.headFor(baseId, target))?.elements[id]).toBeDefined();
    expect((await app.models.head(baseId))?.elements["copy-level"]).toBeUndefined();
  }
}, 120000);

async function cli(access: string | undefined, ...argv: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs"), ...argv, "--json"], {
    env: { ...process.env, MUTINYBIM_SERVER: base, MUTINYBIM_TOKEN: access },
  });
  return JSON.parse(stdout);
}

describe("with the sample project", () => {
  // Prepare the same sample template the server copies when creating a project.
  beforeAll(() => { prepareShowcaseCopies(); }, 180_000);

  test("a read grant exports Showcase IFC and a sheet from the selected model", async () => {
    const owner = await signUp("exports@example.test", "Exporter");
    const created = await post("/models", { name: "Sample", start: "sample" }, owner);
    const id = created.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
    if (!id) throw new Error("No sample model");
    const access = await signInAssistant(owner, "cli:read:" + id);
    await expect(cli(access, "info", "--model", "other")).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(`only covers ${id}`) });
    const ifc = path.join(dataDir, "sample.ifc");
    const svg = path.join(dataDir, "sheet.svg");
    await cli(access, "export", "ifc", "--model", id, "--out", ifc);
    await cli(access, "render", "sheet", "A-103", "--server", base, "--model", id, "--out", svg);
    expect(await readFile(ifc, "utf8")).toContain("IFCWALL");
    expect(await readFile(svg, "utf8")).toContain("A-103");
  }, 90000);
});

if (process.env.MUTINY_TEST_KEYCHAIN === "1") test("CLI keychain survives a process restart and logout revokes the grant", async () => {
  const { credential } = await import("../../../packages/bim-cli/src/login");
  const owner = await signUp("keychain@example.test", "Keychain");
  if (!app) throw new Error("No server");
  const registrations = await app.db.countAssistantClients();
  const approve = async (url: string) => {
    const allowed = await post("/oauth/authorize", { request: new URL(url).search.slice(1), decision: "allow" }, owner);
    await fetch(allowed.headers.get("location") ?? "");
  };
  try {
    const token = await credential(base, "login", "cli:read", approve);
    if (typeof token !== "string") throw new Error(token.message);
    expect(await cli(undefined, "auth", "status")).toMatchObject({ scope: "cli:read" });
    const other = await credential(base, "login", "cli:read", approve, async () => null);
    if (typeof other !== "string") throw new Error(other.message);
    expect(await app.db.countAssistantClients()).toBe(registrations);
    await cli(undefined, "auth", "logout");
    const account = (access: string) => fetch(base + "/cli/account", { headers: { authorization: "Bearer " + access } });
    expect((await account(token)).status).toBe(401);
    expect((await account(other)).status).toBe(200);
  } finally {
    await credential(base, "logout", "cli:read", () => {});
  }
}, 90000);

test("a native proposal PDF needs a verified empty Main registration through publication", async () => {
  await app?.close();
  let model = "";
  let registration: unknown = [];
  const probe = jest.fn(async () => Response.json(registration));
  const fetchImpl = async (input: string) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("/web_ifc_references") || url.searchParams.get("model_id") !== "eq." + model) {
      throw new Error("Unexpected IFC read");
    }
    // A full model read also lists IFC surfaces. Only advance the race fixture
    // for the bounded registration probes made by the PDF publisher.
    if (url.searchParams.get("select") === "id" && url.searchParams.get("limit") === "1") return probe();
    if (url.searchParams.get("order") === "id") return Response.json([]);
    throw new Error("Unexpected IFC query");
  };
  const backend = { url: "https://example.test", secretKey: "test", fetchImpl };
  const db = webRest(backend), managed = managedFiles(backend);
  const ifc = ifcReferences(db, createUploads(db, { id: "test", managed }), managed);
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({ ...createLocalWebStorage(context), ifc }),
  });
  await app.listen();
  const owner = await signUp("owner@example.test", "Owner");
  model = await makeModel(owner, "Workshop");
  const principal = (await app.db.userByEmail("owner@example.test"))!;
  const main = await openMain(owner, model, principal);
  const made = await main.request({ type: "branch_create", name: "Sheet review" }).finally(() => main.close());
  if (made.type !== "branch_saved") throw new Error("No branch");
  const branch = made.branch.branchId;
  const client = await connect(await signInAssistant(owner), () => "accept");
  const run = (action: string, on = branch) => {
    const source = `import { defineScript, documents, units, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ${action} } });`;
    return call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: model, branch: on, script: { source } });
  };
  try {
    const preview = await run(`const view = documents.planView(ctx, { name: "Workshop", level: ctx.model.levels()[0].id });
      const sheet = documents.sheet(ctx, { number: "G-000", name: "Native plan" });
      documents.place(ctx, sheet, view, { x: units.mm(250), y: units.mm(250) });`);
    expect(preview.status).toBe("previewed");
    const saved = await call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved.status).toBe("saved");
    const proof = 'documents.renderSheet(ctx, "G-000", { maxPx: 512 });';
    const pdf = 'documents.exportModel(ctx, { format: "pdf", scope: { sheet: "G-000" } });';
    expect(await run(proof)).toMatchObject({ status: "reported", rendered_images: [{ kind: "sheet" }] });
    const result = await run(pdf);
    expect(result).toMatchObject({ status: "reported", exported_files: [{
      target: "pdf", revision: saved.revision, metadata: { counts: { linkedPlans: 0, viewports: 1 } },
    }] });
    const [file] = result.exported_files as [{ download_url: string; sha256: string }];
    expect(file.download_url).toContain(`/models/${model}/files/copy/${branch}/`);
    const response = await fetch(file.download_url, { headers: { cookie: owner } });
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    expect(await hostedFiles(owner, model)).toEqual([]);
    const other = await signUp("other@example.test", "Other");
    expect((await fetch(file.download_url, { headers: { cookie: other } })).status).toBe(404);

    const nested = await run('branches.create(ctx, { name: "Nested review", from: "Sheet review" });');
    expect(nested.status).toBe("previewed");
    const created = await call(client, "bim_apply_output", (nested.apply_with as { args: Body }).args);
    expect(created.status).toBe("saved");
    const child = (created.branch as { id: string }).id;
    expect(await run(pdf, child)).toMatchObject({ status: "reported", exported_files: [{
      target: "pdf", metadata: { counts: { linkedPlans: 0, viewports: 1 } },
    }] });

    registration = null;
    expect((await run(pdf)).exported_files).toBeUndefined();
    registration = [{ id: "unloaded-link" }];
    expect((await run(pdf)).exported_files).toBeUndefined();
    expect((await run(pdf, child)).exported_files).toBeUndefined();
    // A link appears after the cut and before the copy receipt is published.
    probe.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json([]));
    const changed = await run(pdf);
    expect(changed.exported_files).toBeUndefined();
    expect(changed.export_note).toMatch(/source changed/);

    probe.mockImplementationOnce(async () => {
      await app!.db.deleteAssistantGrantsOf(principal.id);
      return Response.json([]);
    });
    const revoked = await run(pdf);
    expect(revoked.exported_files).toBeUndefined();
    expect(revoked.export_note).toMatch(/open proposal you can edit/);
    expect(await app.db.assistantGrantsOf(principal.id)).toEqual([]);
  } finally { await client.close(); }
}, 120000);

test("a pinned branch IFC report checks saved geometry and revalidates before publishing any output", async () => {
  await app?.close();
  const revision = "a".repeat(64);
  let stable = true;
  let withdrawDuringCut = false;
  const plans = jest.fn(async (_model: string, _request: unknown, allowed: () => Promise<boolean>, expected?: readonly string[]) => {
    if (!await allowed() || expected?.[0] !== revision) throw new Error("Access denied.");
    if (withdrawDuringCut) stable = false;
    return { skipped: [], backgrounds: [{ label: "Synthetic", plan: {
      id: "link", source: { file: "fixture.ifc", sha256: "abc" },
      level: { name: "Level 1", elevationMm: 0 }, cutHeightMm: 1200,
      bounds: { min: { x: 0, y: 0 }, max: { x: 3000, y: 3000 } },
      layers: [{ id: "wall", discipline: "architecture" as const, kind: "cut" as const, category: "wall", segments: [0, 1500, 3000, 1500] }],
      labels: [],
    } }] };
  });
  const verify = jest.fn(async () => stable);
  const surfaces = jest.fn(async (_model: string, allowed: () => Promise<boolean>, _points?: unknown, pins?: readonly string[] | "current") => {
    if (!await allowed()) throw new Error("Access denied.");
    return { sources: [{ modelId: "link", label: "Synthetic", revision, elements: [
      { kind: "beam" as const, ifcClass: "IfcBeam", globalId: "crossing", name: "Beam", box: [1300, -100, 50, 1700, 100, 500] as const },
    ] }], note: null, ...(pins ? { verify } : {}) };
  });
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({
      ...createLocalWebStorage(context),
      ifc: { registrationEmpty: async () => false, revisions: async () => [revision], surfaces, plans, open: async () => null, reap: async () => {}, change: async () => null,
        isCurrentSource: async () => { throw new Error("Unexpected source download"); },
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [] },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  const model_id = await makeModel(owner, "Example");
  const client = await connect(await signInAssistant(owner), () => "accept");
  const run = (action: string, branch?: string, pins?: string[]) => {
    const reads = branch ? { all: true, linked: true, ...(pins ? { linkedRevisions: pins } : {}) } : {};
    const source = `import { defineScript, branches, checks, documents, routes, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) { ${action} } });`;
    return call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, ...(branch ? { branch } : {}), script: { source, reads } });
  };
  const save = async (preview: Body, review: "assistant" | "plan") => {
    expect(preview).toMatchObject({ status: "previewed" });
    const applying = call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    // A routed duct now has visual evidence and waits for the owner's page decision.
    if (review === "plan") {
      const id = await waitingApproval(owner);
      const page = await fetch(`${base}/approvals/${id}?view=after`, { headers: { cookie: owner } });
      expect(await page.text()).toContain('data-layer="after"');
      await approveOnPage(owner, id);
    }
    const saved = await applying;
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  try {
    const made = await save(await run('branches.create(ctx, { name: "Coordination", from: "main" });'), "assistant");
    const branch = (made.branch as { id: string }).id;
    const duct = `routes.along(ctx, {
      id: "sample-duct", level: ctx.model.levels()[0].id, domain: "duct", size: routes.round(units.mm(150)),
      system: { id: "supply", kind: "supply_air", name: "Supply" }, height: units.mm(250),
      points: [{ x: units.mm(0), y: units.mm(0) }, { x: units.mm(3000), y: units.mm(0) }],
    });`;
    const sheet = `const plan = documents.planView(ctx, { name: "Branch plan", level: ctx.model.levels()[0].id });
      const sheet = documents.sheet(ctx, { number: "M-101", name: "Branch plan" });
      documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(250) });`;
    await save(await run(duct + sheet, branch), "plan");
    const report = 'ctx.report("hits", checks.clashes(ctx, { scope: "all", includeLinked: true }).flatMap(f => (f.linked ?? []).map(l => l.globalId)));';
    // The edit above read the proposal with reads.all: its preview, its apply and the approved save each rechecked Main's registration.
    expect(verify).toHaveBeenCalledTimes(3);
    verify.mockClear();
    // Without pins the proposal reads Main's registration as it stands, under the same recheck.
    expect(await run(report, branch)).toMatchObject({ status: "reported", report: [{ label: "hits", value: ["crossing"] }], linked_revisions: [revision] });
    expect(surfaces).toHaveBeenCalledWith(model_id, expect.any(Function), undefined, "current");
    expect(verify).toHaveBeenCalledTimes(1);
    verify.mockClear();
    const result = await run(report, branch, [revision]);
    expect(result).toMatchObject({ status: "reported", report: [{ label: "hits", value: ["crossing"] }], linked_revisions: [revision] });
    expect(surfaces).toHaveBeenCalledWith(model_id, expect.any(Function), undefined, [revision]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect((await run(report, branch, ["e".repeat(64)])).message).toMatch(/Unable to verify/);
    // An edit reads the same pinned registration. Its preview names the revisions and the apply checks them again.
    const pinnedEdit = await run(duct.replace("sample-duct", "second"), branch, [revision]);
    expect(pinnedEdit).toMatchObject({ status: "previewed", linked_revisions: [revision], apply_with: { args: { linked_revisions: [revision] } } });
    verify.mockClear();
    await save(pinnedEdit, "plan");
    // After the apply's own run, and again once the person has approved.
    expect(verify).toHaveBeenCalledTimes(2);
    const proof = 'documents.renderSheet(ctx, "M-101", { maxPx: 512 });';
    const pdf = 'documents.exportModel(ctx, { format: "pdf", scope: { sheet: "M-101" } });';
    // Without pins the PDF is cut from Main's registration as it stands.
    expect(await run(pdf, branch)).toMatchObject({ status: "reported", exported_files: [{ target: "pdf", metadata: { counts: { linkedPlans: 1 } } }] });
    expect(plans).toHaveBeenCalledTimes(1);
    expect(plans).toHaveBeenCalledWith(model_id, expect.anything(), expect.any(Function), [revision]);
    plans.mockClear();
    const sent = await run(proof + pdf, branch, [revision]);
    expect(sent).toMatchObject({ status: "reported", rendered_images: [{ kind: "sheet" }],
      exported_files: [{ target: "pdf", metadata: { counts: { linkedPlans: 1 } } }] });
    const [file] = sent.exported_files as [{ download_url: string; sha256: string }];
    expect(file.download_url).toContain(`/models/${model_id}/files/copy/${branch}/`);
    const response = await fetch(file.download_url, { headers: { cookie: owner } });
    expect(response.status).toBe(200);
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    expect(await hostedFiles(owner, model_id)).toEqual([]);
    const other = await signUp("other@example.com", "Other");
    expect((await fetch(file.download_url, { headers: { cookie: other } })).status).toBe(404);
    expect(plans).toHaveBeenCalledTimes(2);
    expect(plans).toHaveBeenCalledWith(model_id, expect.anything(), expect.any(Function), [revision]);
    const glb = 'documents.exportModel(ctx, { format: "glb", scope: "model" });';
    expect((await run(glb, branch, [revision])).message).toMatch(/Run other exports/);
    expect((await run(duct.replace("sample-duct", "third") + pdf, branch, [revision])).message).toMatch(/export after the edit is saved/);
    withdrawDuringCut = true;
    const withdrawn = await run(report + proof + pdf, branch, [revision]);
    expect(withdrawn.message).toMatch(/registration changed/);
    expect(withdrawn.exported_files).toBeUndefined();
    expect(withdrawn.rendered_images).toBeUndefined();
    expect(withdrawn.report).toBeUndefined();
    stable = false;
    const stale = await run(report, branch, [revision]);
    expect(stale.message).toMatch(/registration changed/);
    expect(stale.report).toBeUndefined();
  } finally { await client.close(); }
}, 120000);

test("a branch sheet draws the same linked plan underlay as Main, and a copy that may not says so", async () => {
  await app?.close();
  const bytes = await readFile(path.join(__dirname, "../../../scripts/bim/studio.ifc"));
  const version = { id: "v1", number: 1, bytes: bytes.length, fragBytes: 1, fileId: "source", originalFileName: "studio.ifc",
    createdAt: "now", suppliedBy: { name: "Test", organization: null } };
  let refs: IfcReference[] = [{ id: "studio", label: "Studio", currentVersionId: "v1", disciplines: ["architecture"], contributor: null,
    adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null, versions: [version] }];
  let main = "";
  // Files and links belong to Main. Nothing is stored under a copy's id.
  const list = async (model: string) => model === main ? refs : [];
  const find = jest.fn(async (model: string, id: string) => model === main && id === "source"
    ? { id, model_id: main, category: "ifc", committed: true, size_bytes: bytes.length } as unknown as Upload : null);
  const cuts = hostedPlans(list, { find, open: async () => ({ body: new Blob([bytes]).stream(), size: bytes.length }) as never }, () => null);
  const plans = jest.fn(cuts);
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({
      ...createLocalWebStorage(context),
      ifc: { registrationEmpty: async model => (await list(model)).length === 0, revisions: async model => registeredRevisions(model, await list(model)),
        surfaces: hostedSurfaces(list, async () => ({ skipped: 0, elements: [] })), plans, open: async () => null, reap: async () => {}, change: async () => null,
        isCurrentSource: async () => { throw new Error("Unexpected source download"); },
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [] },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  main = await makeModel(owner, "Example");
  const client = await connect(await signInAssistant(owner), () => "accept");
  const script = (action: string) => ({ source: `import { defineScript, branches, documents, units } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { ids: [], levels: true, kinds: ["view", "sheet"] }, parameters: {}, run(ctx) { ${action} } });` });
  const run = (action: string, target: Body = { branch: "main" }) =>
    client.callTool({ name: "bim_run_script", arguments: { project_id: HOSTED_PROJECT_ID, model_id: main, script: script(action), ...target } }) as Promise<{ content: { type: string; text?: string; data?: string }[] }>;
  const answer = (result: Awaited<ReturnType<typeof run>>) => JSON.parse(result.content.find(c => c.type === "text")!.text!) as Body;
  const picture = (result: Awaited<ReturnType<typeof run>>) => result.content.find(c => c.type === "image")?.data;
  const save = async (action: string, target?: Body) => {
    const preview = answer(await run(action, target));
    expect(preview).toMatchObject({ status: "previewed" });
    const saved = await call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  try {
    await save(`ctx.edit({ type: "create_level", levelId: "studio-level", name: "Studio", elevationMm: 9000 });
      ctx.edit({ type: "set_level_linked_storey", levelId: "studio-level", linkId: "studio", storeyName: "Level 1" });
      const plan = documents.planView(ctx, { name: "Mechanical plan", level: "studio-level", scale: 48 });
      ctx.edit({ type: "set_view_crop", viewId: plan, crop: { min: { x: -5000, y: 3000 }, max: { x: 1000, y: 9000 } } });
      ctx.edit({ type: "set_view_properties", viewId: plan, props: { references: { studio: { visible: true, halftone: true } } } });
      const sheet = documents.sheet(ctx, { number: "M-101", name: "Mechanical plan" });
      documents.place(ctx, sheet, plan, { x: units.mm(200), y: units.mm(200) });`);
    const branch = ((await save('branches.create(ctx, { name: "Coordination", from: "main" });')).branch as { id: string }).id;
    // The drawing area only: the title block names the model or copy.
    const region = "regionMm: { min: { x: 120, y: 120 }, max: { x: 280, y: 280 } }, maxPx: 600";
    const proof = `documents.renderSheet(ctx, "M-101", { ${region} });`;
    const bare = `documents.renderSheet(ctx, "M-101", { ${region}, linkedModels: false });`;
    const onMain = await run(proof);
    expect(answer(onMain)).toMatchObject({ status: "reported", rendered_images: [{ kind: "sheet" }] });
    expect(picture(onMain)).toBeDefined();
    expect(picture(onMain)).not.toBe(picture(await run(bare)));
    // Named beside Main's id, or by the copy's own id.
    for (const target of [{ branch }, { model_id: `${main}~${branch}` }]) {
      plans.mockClear();
      const onBranch = await run(proof, target);
      expect(answer(onBranch).render_note).toBeUndefined();
      expect(picture(onBranch)).toBe(picture(onMain));
      expect(plans).toHaveBeenCalledWith(main, expect.anything(), expect.any(Function), registeredRevisions(main, refs));
    }
    const pdf = 'documents.exportModel(ctx, { format: "pdf", scope: { sheet: "M-101" } });';
    expect(answer(await run(pdf, { branch }))).toMatchObject({ exported_files: [{ metadata: { counts: { linkedPlans: 1 } } }] });

    // One file drawn and one left out: the picture keeps the first and names the second. No PDF is made without it.
    plans.mockImplementation(async (...args) => ({ ...await cuts(...args), skipped: [{ referenceId: "services", label: "Services", reason: "The file could not be read." }] }));
    const without = await run(proof, { branch });
    expect(answer(without).render_note).toMatch(/"Mechanical plan".*"Services": The file could not be read\./);
    expect(picture(without)).toBe(picture(onMain));
    const stopped = answer(await run(pdf, { branch }));
    expect(stopped.exported_files).toBeUndefined();
    expect(stopped.export_note).toMatch(/"Services": The file could not be read\..*hide it in the view/);
    plans.mockImplementation(cuts);

    // A private copy may not read Main's links. Its picture says what it leaves out, and its PDF is withheld.
    const principal = (await app.db.userByEmail("owner@example.com"))!;
    const session = await openMain(owner, main, principal);
    const made = await session.lineageRequest({ type: "lineage_create", name: "Private option", role: "private_option" }).finally(() => session.close());
    if (made.type !== "lineage_saved") throw new Error("No private copy");
    const privateCopy = { model_id: `${main}~${made.lineage.id}` };
    plans.mockClear();
    const onPrivate = await run(proof, privateCopy);
    expect(answer(onPrivate).render_note).toMatch(/underlays are left out.*open proposal you can edit/);
    expect(picture(onPrivate)).toBe(picture(await run(bare)));
    expect(answer(await run(bare, privateCopy)).render_note).toBeUndefined();
    const withheld = answer(await run(pdf, privateCopy));
    expect(withheld.exported_files).toBeUndefined();
    expect(withheld.export_note).toMatch(/open proposal you can edit/);
    expect(plans).not.toHaveBeenCalled();

    // The file is replaced after the cut and before the PDF is published.
    plans.mockImplementationOnce(async (...args) => {
      const cut = await cuts(...args);
      refs = [{ ...refs[0]!, adjustment: { x: 500, y: 0, z: 0, rotationDeg: 0 } }];
      return cut;
    });
    expect(answer(await run(pdf, { branch })).exported_files).toBeUndefined();
    // A cut that fails is named. It never comes back as a sheet with nothing linked.
    find.mockResolvedValueOnce(null);
    const failed = await run(proof, { branch });
    expect(answer(failed).render_note).toMatch(/linked plan is unavailable/);
    expect(picture(failed)).toBeUndefined();

    // Once access ends while the plan is cut, no picture leaves.
    plans.mockImplementationOnce(async (...args) => {
      const cut = await cuts(...args);
      await app!.db.deleteAssistantGrantsOf(principal.id);
      return cut;
    });
    expect(picture(await run(proof, { branch }))).toBeUndefined();
  } finally { await client.close(); }
}, 180000);

test("a proposal and a proposal of a proposal read Main's linked IFC for edits, pinned or as registered, and a changed registration is named", async () => {
  await app?.close();
  const reference = (versionId: string): IfcReference => {
    const version = (id: string) => ({
      id, number: 1, bytes: 1, fragBytes: 2, fileId: "private", originalFileName: "private",
      createdAt: "now", suppliedBy: { name: "private", organization: null },
    });
    return {
      id: "architecture", label: "Synthetic architecture", currentVersionId: versionId, disciplines: ["architecture"], contributor: null,
      adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null, versions: [version("v1"), version("v2")],
    };
  };
  let refs = [reference("v1")];
  // The second issue of the synthetic file raises the wall.
  const read = jest.fn(async (version: string) => ({ skipped: 0, elements: [{
    globalId: "partition", ifcClass: "IFCWALL", name: "IFCWALL", kind: "wall" as const,
    box: [0, 1500, 0, 3000, 1650, version === "v1" ? 3000 : 3300] as const,
  }] }));
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({
      ...createLocalWebStorage(context),
      ifc: { registrationEmpty: async () => refs.length === 0, revisions: async () => registeredRevisions("unused", refs), surfaces: hostedSurfaces(async () => refs, read), open: async () => null, reap: async () => {}, change: async () => null,
        plans: async () => { throw new Error("Unexpected plan read"); },
        isCurrentSource: async () => { throw new Error("Unexpected source download"); },
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [] },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  const model_id = await makeModel(owner, "Example");
  const client = await connect(await signInAssistant(owner), () => "accept");
  const run = (action: string, reads: Body, branch?: string, on = model_id) => {
    const source = `import { defineScript, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) { ${action} } });`;
    return call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: on, ...(branch ? { branch } : {}), script: { source, reads } });
  };
  const apply = (preview: Body) => call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const save = async (preview: Body) => {
    expect(preview).toMatchObject({ status: "previewed" });
    const saved = await apply(preview);
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  // An edit only the linked wall can decide: a level at the top of the architect's wall.
  const levelAtWallTop = (id: string) => `const wall = ctx.model.linkedElements({ kind: "wall" })[0];
    if (!wall) throw new Error("No linked wall was read.");
    ctx.edit({ type: "create_level", levelId: "${id}", name: "Top of ${id}", elevationMm: wall.box[5] });
    ctx.label("Level at the linked wall top");`;
  const walls = 'ctx.report("tops", ctx.model.linkedElements({ kind: "wall" }).map(w => w.box[5]));';
  const levels = async (branch?: string) => {
    const result = await run('ctx.report("levels", ctx.model.levels().map(l => [l.id, l.elevationMm]));', { levels: true }, branch);
    return Object.fromEntries((result.report as [{ value: [string, number][] }])[0].value);
  };
  const mainRevisions = async () => {
    const result = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, script: { source: KIT_EXAMPLE_SOURCES["branch-ifc-revisions"] } });
    expect(result).toMatchObject({ status: "reported", report: [{ label: "linkedRevisions" }] });
    // Main reads its own registration unguarded, as before: nothing is bound to the preview.
    expect(result.linked_revisions).toBeUndefined();
    return (result.report as [{ value: string[] }])[0].value;
  };
  try {
    const pins = await mainRevisions();
    expect(pins).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)]);
    // Main: the same edit script lands as it always did, and carries no pinned revisions.
    const onMain = await run(levelAtWallTop("main-top"), { levels: true, linked: true });
    expect(onMain.linked_revisions).toBeUndefined();
    expect((onMain.apply_with as { args: Body }).args.linked_revisions).toBeUndefined();
    await save(onMain);
    expect((await run(walls, { linked: true, linkedRevisions: pins })).message).toMatch(/only on a working copy/);

    const direct = ((await save(await run('branches.create(ctx, { name: "Mechanical", from: "main" });', {}))).branch as { id: string }).id;
    const stacked = ((await save(await run('branches.create(ctx, { name: "Mechanical rooms", from: "Mechanical" });', {}))).branch as { id: string }).id;

    // A proposal made from Main: an edit reads the wall with no revisions copied by hand.
    const inherited = await run(levelAtWallTop("direct-top"), { levels: true, linked: true }, direct);
    expect(inherited).toMatchObject({ status: "previewed", linked_revisions: pins, apply_with: { args: { linked_revisions: pins } } });
    await save(inherited);
    await save(await run(levelAtWallTop("direct-pinned"), { levels: true, linked: true, linkedRevisions: pins }, direct));

    // A proposal made from that proposal reaches Main's registration through its line.
    for (const reads of [{ linked: true }, { linked: true, linkedRevisions: pins }]) {
      expect(await run(walls, reads, stacked)).toMatchObject({ status: "reported", report: [{ label: "tops", value: [3000] }], linked_revisions: pins });
    }
    await save(await run(levelAtWallTop("stacked-top"), { levels: true, linked: true }, stacked));
    await save(await run(levelAtWallTop("stacked-pinned"), { levels: true, linked: true, linkedRevisions: pins }, stacked));
    expect(await levels(stacked)).toMatchObject({ "stacked-top": 3000, "stacked-pinned": 3000 });
    expect(await levels(direct)).toMatchObject({ "direct-top": 3000, "direct-pinned": 3000 });
    expect(await levels(direct)).not.toHaveProperty("stacked-top");
    expect(Object.keys(await levels())).not.toEqual(expect.arrayContaining(["direct-top"]));

    // The architect issues a new file after two previews were shown and before they were approved.
    const waitingInherited = await run(levelAtWallTop("after-issue"), { levels: true, linked: true }, stacked);
    const waitingPinned = await run(levelAtWallTop("after-issue-pinned"), { levels: true, linked: true, linkedRevisions: pins }, direct);
    expect(waitingInherited).toMatchObject({ status: "previewed", linked_revisions: pins });
    expect(waitingPinned).toMatchObject({ status: "previewed", linked_revisions: pins });
    refs = [reference("v2")];
    const [current] = await mainRevisions();
    expect(current).not.toBe(pins[0]);
    const staleInherited = await apply(waitingInherited);
    expect(staleInherited).toMatchObject({ status: "stale_preview", code: "stale_linked_revisions", current_linked_revisions: [current], nothing_changed: true });
    expect(staleInherited.message).toContain(current);
    const stalePinned = await apply(waitingPinned);
    expect(stalePinned).toMatchObject({ status: "refused", code: "stale_linked_revisions", nothing_changed: true });
    expect(stalePinned.message).toContain(current);
    for (const branch of [direct, stacked]) {
      const stale = await run(walls, { linked: true, linkedRevisions: pins }, branch);
      expect(stale).toMatchObject({ status: "refused", code: "stale_linked_revisions" });
      expect(stale.message).toContain(current);
      expect(stale.report).toBeUndefined();
      expect(await levels(branch)).not.toHaveProperty("after-issue");
      expect(await levels(branch)).not.toHaveProperty("after-issue-pinned");
    }
    // Previewed again, both read the new file: the level follows the raised wall.
    await save(await run(levelAtWallTop("after-issue"), { levels: true, linked: true }, stacked));
    await save(await run(levelAtWallTop("after-issue-pinned"), { levels: true, linked: true, linkedRevisions: [current!] }, direct));
    expect(await levels(stacked)).toMatchObject({ "after-issue": 3300, "stacked-top": 3000 });
    expect(await levels(direct)).toMatchObject({ "after-issue-pinned": 3300 });

    // Another account that the model was never shared with reaches neither the copy nor Main's link.
    const stranger = await connect(await signInAssistant(await signUp("other@example.com", "Other")), () => "accept");
    try {
      const denied = await call(stranger, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id, branch: stacked,
        script: { source: `import { defineScript } from "@permitzip/bim-script";
          export default defineScript({ kind: "layout", reads: { linked: true }, parameters: {}, run(ctx) { ${walls} } });`, reads: { linked: true } } });
      expect(denied.report).toBeUndefined();
      expect(JSON.stringify(denied)).not.toContain(current);
    } finally { await stranger.close(); }

    // A private working copy is not a proposal: the owner edits it, and it still reads no linked model.
    const principal = (await app.db.userByEmail("owner@example.com"))!;
    const main = await openMain(owner, model_id, principal);
    const made = await main.lineageRequest({ type: "lineage_create", name: "Private study", role: "private_option" }).finally(() => main.close());
    if (made.type !== "lineage_saved") throw new Error("No private copy");
    const privateCopy = `${model_id}~${made.lineage.id}`;
    const onPrivate = await run(walls, { linked: true }, undefined, privateCopy);
    expect(onPrivate).toMatchObject({ status: "reported", report: [{ label: "tops", value: [] }] });
    expect(onPrivate.linked_note).toMatch(/open proposal/);
    expect(onPrivate.linked_revisions).toBeUndefined();
    const pinnedOnPrivate = await run(walls, { linked: true, linkedRevisions: [current!] }, undefined, privateCopy);
    expect(pinnedOnPrivate.message).toMatch(/Unable to verify/);
    expect(pinnedOnPrivate.message).not.toContain(current);

    // Once the proposal in the middle is closed, the one made from it no longer reaches Main's link.
    await save(await run(`branches.close(ctx, { target: "${direct}", reason: "Superseded" });`, {}));
    const cut = await run(walls, { linked: true }, stacked);
    expect(cut).toMatchObject({ status: "reported", report: [{ label: "tops", value: [] }] });
    expect(cut.linked_note).toMatch(/unverified/);
    expect(cut.linked_revisions).toBeUndefined();
    const cutPinned = await run(walls, { linked: true, linkedRevisions: [current!] }, stacked);
    expect(cutPinned.message).toMatch(/Unable to verify/);
    expect(cutPinned.message).not.toContain(current);
  } finally { await client.close(); }
}, 180000);

test("view-only open proposal runs verified Main IFC clash and point reports without branch writes and fails closed on drift, edits, or TOCTOU", async () => {
  await app?.close();
  const makeRef = (id: string, versionId: string, adjustment = { x: 0, y: 0, z: 0, rotationDeg: 0 }): IfcReference => {
    const version = (vid: string) => ({
      id: vid, number: 1, bytes: 1, fragBytes: 2, fileId: "private", originalFileName: "private",
      createdAt: "now", suppliedBy: { name: "private", organization: null },
    });
    return {
      id, label: `Synthetic ${id}`, currentVersionId: versionId, disciplines: ["structure"], contributor: null,
      adjustment, adjustedAt: null, versions: [version("v1"), version("v2")],
    };
  };
  let refs: IfcReference[] = [makeRef("structure", "v1")];
  let onListCall: (() => Promise<void>) | undefined;
  const list = async () => {
    if (onListCall) {
      const hook = onListCall;
      onListCall = undefined;
      await hook();
    }
    return refs;
  };
  const read = jest.fn(async (_version: string, _bytes: number, _adj: unknown, points?: readonly { xMm: number; yMm: number }[]) => ({
    skipped: 0,
    elements: [{
      globalId: "crossing", ifcClass: "IFCBEAM", name: "Crossing beam", kind: "beam" as const,
      box: [1300, -100, 50, 1700, 100, 500] as const,
    }],
    ...(points ? {
      columns: points.map(() => ({
        partial: false,
        hits: [{ globalId: "roof-1", ifcClass: "IFCROOF", zMm: [4200, 4450] }],
      })),
    } : {}),
  }));
  const realSurfaces = hostedSurfaces(list, read);
  app = createApp(config(port), {
    editor: false, scripts, storage: context => ({
      ...createLocalWebStorage(context),
      ifc: {
        registrationEmpty: async () => refs.length === 0,
        revisions: async model => registeredRevisions(model, refs),
        surfaces: realSurfaces,
        plans: async () => { throw new Error("Unexpected plan read"); },
        open: async () => null, reap: async () => {}, change: async () => null,
        isCurrentSource: async () => { throw new Error("Unexpected source download"); },
        panel: async () => { throw new Error("Unexpected panel read"); }, session: async () => [],
      },
    }),
  });
  await app.listen();
  const owner = await signUp("owner@example.com", "Owner");
  const viewer = await signUp("viewer@example.com", "Viewer");
  const model_id = await makeModel(owner, "Branch Clash View-Only");
  // Share view-only: viewer has read access to Main and open proposals, NEVER branch write permission.
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId: model_id, email: "viewer@example.com", role: "view" });
  const ownerClient = await connect(await signInAssistant(owner), () => "accept");
  const viewerClient = await connect(await signInAssistant(viewer), () => "accept");

  const runAs = (who: Client, action: string, reads: Body, branch?: string, extraArgs: Body = {}, on = model_id) => {
    const source = `import { defineScript, branches, checks, documents, routes, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {}, run(ctx) { ${action} } });`;
    return call(who, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: on, ...(branch ? { branch } : {}), script: { source, reads }, ...extraArgs });
  };
  const saveAs = async (who: Client, preview: Body, review: "assistant" | "plan" = "assistant") => {
    expect(preview).toMatchObject({ status: "previewed" });
    const applying = call(who, "bim_apply_output", (preview.apply_with as { args: Body }).args);
    if (review === "plan") {
      const id = await waitingApproval(owner);
      await approveOnPage(owner, id);
    }
    const saved = await applying;
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  try {
    // Owner creates an open proposal branch and routes a 150 mm duct crossing the synthetic Main beam.
    const branch = ((await saveAs(ownerClient, await runAs(ownerClient, 'branches.create(ctx, { name: "MEP Coordination", from: "main" });', {}))).branch as { id: string }).id;
    const duct = `routes.along(ctx, {
      id: "branch-duct", level: ctx.model.levels()[0].id, domain: "duct", size: routes.round(units.mm(150)),
      system: { id: "supply", kind: "supply_air", name: "Supply" }, height: units.mm(250),
      points: [{ x: units.mm(0), y: units.mm(0) }, { x: units.mm(3000), y: units.mm(0) }],
    });
    const plan = documents.planView(ctx, { name: "Branch plan", level: ctx.model.levels()[0].id });
    const sheet = documents.sheet(ctx, { number: "M-101", name: "Branch plan" });
    documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(250) });`;
    await saveAs(ownerClient, await runAs(ownerClient, duct, { all: true }, branch), "plan");

    // 1. Viewer reads Main's complete IFC revisions with branch-ifc-revisions (no branch writes).
    const revResult = await call(viewerClient, "bim_run_script", {
      project_id: HOSTED_PROJECT_ID, model_id, script: { source: KIT_EXAMPLE_SOURCES["branch-ifc-revisions"] },
    });
    expect(revResult).toMatchObject({ status: "reported", report: [{ label: "linkedRevisions" }] });
    const pins = (revResult.report as [{ value: string[] }])[0].value;
    expect(pins).toHaveLength(1);

    // 2. Missing explicit pin on view-only open proposal -> fails closed (no linked geometry).
    const clashScript = 'ctx.report("hits", checks.clashes(ctx, { scope: "all", includeLinked: true }).flatMap(f => (f.linked ?? []).map(l => l.globalId)));';
    const unpinned = await runAs(viewerClient, clashScript, { all: true, linked: true }, branch);
    expect(unpinned.status).toBe("reported");
    expect(unpinned.report).toContainEqual({ label: "hits", value: [] });
    expect(unpinned.report).toContainEqual(expect.objectContaining({ label: "Clash check scope" }));
    expect(unpinned.linked_note).toMatch(/linkedRevisions|unverified/);
    expect(unpinned.linked_revisions).toBeUndefined();

    // 3. With explicit complete Main pin, view-only report-only clash script SUCCEEDS without branch writes!
    const pinnedClash = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(pinnedClash).toMatchObject({
      status: "reported",
      report: [{ label: "hits", value: ["crossing"] }],
      linked_revisions: pins,
    });

    // 4. Native post-run clashes option (`clashes: { scope: "all", include_linked: true }`) ALSO succeeds!
    const nativeClash = await runAs(
      viewerClient,
      'ctx.report("ok", true);',
      { all: true, linked: true, linkedRevisions: pins },
      branch,
      { clashes: { scope: "all", include_linked: true } },
    );
    expect(nativeClash).toMatchObject({ status: "reported", linked_revisions: pins });
    expect(JSON.stringify(nativeClash.clashes)).toContain("crossing");

    // 5. Native point read (`linkedPoints` + `ctx.model.linkedPointSamples()`) succeeds on view-only open proposal!
    const pointRead = await runAs(
      viewerClient,
      'ctx.report("samples", ctx.model.linkedPointSamples());',
      { linkedPoints: [{ xMm: 1500, yMm: 0 }], linkedRevisions: pins },
      branch,
    );
    expect(pointRead).toMatchObject({
      status: "reported",
      linked_revisions: pins,
      report: [{
        label: "samples",
        value: [{ xMm: 1500, yMm: 0, status: "hit", hits: [{ modelId: "structure", globalId: "roof-1", zMm: [4200, 4450] }] }],
      }],
    });

    // 6. Editing script on view-only open proposal with Main IFC pin -> refused cleanly (report-only boundary)!
    const editAttempt = await runAs(
      viewerClient,
      'ctx.edit({ type: "create_level", levelId: "illegal", name: "Illegal", elevationMm: 3000 });',
      { levels: true, linked: true, linkedRevisions: pins },
      branch,
    );
    expect(editAttempt).toMatchObject({ status: "refused", code: "branch_linked_report_only", nothing_changed: true });
    expect(editAttempt.message).toMatch(/report-only/);

    // 7. Sheet render and PDF export on view-only open proposal with Main IFC pin -> refused cleanly!
    const renderAttempt = await runAs(
      viewerClient,
      'documents.renderSheet(ctx, "M-101", { maxPx: 512 });',
      { all: true, linked: true, linkedRevisions: pins },
      branch,
    );
    expect(renderAttempt).toMatchObject({ status: "refused", code: "branch_linked_report_only", nothing_changed: true });
    const exportAttempt = await runAs(
      viewerClient,
      'documents.exportModel(ctx, { format: "pdf", scope: { sheet: "M-101" } });',
      { all: true, linked: true, linkedRevisions: pins },
      branch,
    );
    expect(exportAttempt).toMatchObject({ status: "refused", code: "branch_linked_report_only", nothing_changed: true });

    // 8. Tampered / wrong-project / drifted pins -> fail closed!
    const tampered = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: ["f".repeat(64)] }, branch);
    expect(tampered).toMatchObject({ status: "refused", code: "stale_linked_revisions", nothing_changed: true });
    expect(tampered.report).toBeUndefined();

    // Re-versioned Main link -> fails closed!
    refs = [makeRef("structure", "v2")];
    const driftedVersion = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(driftedVersion).toMatchObject({ status: "refused", code: "stale_linked_revisions", nothing_changed: true });
    expect(driftedVersion.report).toBeUndefined();

    // Moved/rotated Main link placement -> fails closed!
    refs = [makeRef("structure", "v1", { x: 1, y: 0, z: 0, rotationDeg: 15 })];
    const driftedPlacement = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(driftedPlacement).toMatchObject({ status: "refused", code: "stale_linked_revisions", nothing_changed: true });

    // Added second link on Main (partial pin) -> fails closed!
    refs = [makeRef("structure", "v1"), makeRef("arch", "v1")];
    const partialPin = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(partialPin).toMatchObject({ status: "refused", code: "stale_linked_revisions", nothing_changed: true });

    // Restore original Main registration for TOCTOU tests.
    refs = [makeRef("structure", "v1")];

    // 9. TOCTOU: Main link drifts between pre-check and return -> fails closed, withholds results!
    let listCalls = 0;
    onListCall = async () => {
      listCalls += 1;
      // 1st list is initial read, 2nd is hostedSurfaces post-read verify, 3rd is post-sandbox verifyLinks.
      // Drift Main on the 3rd list (after sandbox ran, before returning results).
      if (listCalls < 3) onListCall = async () => {
        listCalls += 1;
        if (listCalls < 3) onListCall = async () => { refs = [makeRef("structure", "v2")]; };
      };
    };
    const toctouDrift = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(toctouDrift).toMatchObject({ status: "refused", nothing_changed: true });
    expect(toctouDrift.message).toMatch(/changed during the run/);
    expect(toctouDrift.report).toBeUndefined();
    refs = [makeRef("structure", "v1")];

    // 10. TOCTOU: proposal is closed between pre-check and return -> fails closed, withholds results!
    const secondBranch = ((await saveAs(ownerClient, await runAs(ownerClient, 'branches.create(ctx, { name: "MEP Closing", from: "main" });', {}))).branch as { id: string }).id;
    await saveAs(ownerClient, await runAs(ownerClient, duct, { all: true }, secondBranch), "plan");
    let closeCountdown = 0;
    const armClose = () => {
      onListCall = async () => {
        closeCountdown += 1;
        if (closeCountdown < 3) armClose();
        else await saveAs(ownerClient, await runAs(ownerClient, `branches.close(ctx, { target: "${secondBranch}", reason: "Closed mid-run" });`, {}));
      };
    };
    armClose();
    const toctouClosed = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, secondBranch);
    expect(toctouClosed).toMatchObject({ status: "refused", nothing_changed: true });
    expect(toctouClosed.message).toMatch(/changed during the run/);
    expect(toctouClosed.report).toBeUndefined();

    // Closed proposal stays refused on subsequent calls and leaks zero Main revisions.
    const afterClose = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, secondBranch);
    expect(afterClose).toMatchObject({ status: "refused", code: "linked_revisions_unverified", nothing_changed: true });
    expect(afterClose.message).not.toContain(pins[0]);

    // 11. TOCTOU: viewer's assistant grant is revoked between pre-check and return -> fails closed!
    const viewerUser = (await app.db.userByEmail("viewer@example.com"))!;
    let revokeCountdown = 0;
    const armRevoke = () => {
      onListCall = async () => {
        revokeCountdown += 1;
        if (revokeCountdown < 3) armRevoke();
        else await app!.db.deleteAssistantGrantsOf(viewerUser.id);
      };
    };
    armRevoke();
    const toctouRevoked = await runAs(viewerClient, clashScript, { all: true, linked: true, linkedRevisions: pins }, branch);
    expect(toctouRevoked).toMatchObject({ status: "refused", nothing_changed: true });
    expect(toctouRevoked.message).toMatch(/changed during the run/);
    expect(toctouRevoked.report).toBeUndefined();
  } finally {
    await viewerClient.close();
    await ownerClient.close();
  }
}, 180000);

async function reviewBranchFixture() {
  const email = "review-owner@example.test";
  const owner = await signUp(email, "Robin");
  const projectId = await makeModel(owner, "Workshop");
  const principal = await app!.db.userByEmail(email);
  if (!principal) throw new Error("No signed-in owner");
  const main = await openMain(owner, projectId, principal);
  const made = await main.request({ type: "branch_create", name: "Upper floor" }).finally(() => main.close());
  if (made.type !== "branch_saved") throw new Error("No branch");
  const branch = await openMain(owner, made.branch.modelId, principal);
  // Empty drafts support collaboration before any model edits.
  branch.close();
  const request = async (input: Body) => {
    const response = await fetch(base + "/api/hosted/merges", {
      method: "POST", headers: { cookie: owner, origin: base, "x-merge-user": principal.id, "content-type": "application/json" },
      body: JSON.stringify({ projectId, request: input }),
    });
    expect(response.status).toBe(200);
    return (await response.json() as { pull: { id: string; version: number; threads: { id: string }[] } }).pull;
  };
  const pull = await request({
    action: "pullCreate", branchId: made.branch.branchId, title: "Review level elevation", body: "Check Upper",
    draft: true, branchHead: 0, mainHead: 0, reviewerIds: [],
  });
  const read = () => request({ action: "pullGet", id: pull.id });
  const client = await connect(await signInAssistant(owner));
  const target = { project_id: HOSTED_PROJECT_ID, model_id: projectId };
  const source = (body: string) => `import { defineScript, pullRequests } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { pullRequests: "${pull.id}" }, parameters: {}, run(ctx) { ${body} } });`;
  const run = (agent: Client, body: string) => call(agent, "bim_run_script", { ...target, script: { source: source(body) } });
  return { owner, projectId, principal, made, pull, read, client, target, source, run };
}

test.each([false, true])("model pull request scripts read a review and publish only an approved agent comment at that version (picture %s)", async withPicture => {
  const image = { alt: "Upper floor detail", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4/x8AAwAB//wl3FEAAAAASUVORK5CYII=" };
  const { owner, projectId, principal, made, pull, read, client, target, source, run } = await reviewBranchFixture();
  try {
    const list = await call(client, "bim_run_script", { ...target, script: { source: KIT_EXAMPLE_SOURCES["model-pull-requests"] } });
    expect(list).toMatchObject({ status: "reported", report: [{ value: [{ id: pull.id, version: pull.version }] }] });
    const comment = { body: "Confirm the 4200 mm elevation.", ...(withPicture ? { image } : {}) };
    const note = `pullRequests.comment(ctx, ${JSON.stringify(comment)});`;
    const checked = await call(client, "bim_check_output", { script: { source: source(note) } });
    expect(checked.status).toBe("ok");
    const preview = await run(client, note);
    expect(preview).toMatchObject({
      status: "previewed", nothing_changed: true, approval: "ask_every_time",
      branch_action: { action: "pull_comment", id: pull.id, version: pull.version, ...comment },
    });
    const args = (preview.apply_with as { args: Body }).args;
    expect(await read()).toEqual(pull);
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "not_approved" });
    expect(await read()).toEqual(pull);
    const id = await waitingApproval(owner);
    if (withPicture) {
      const get = async (path: string) => (await fetch(base + path, { headers: { cookie: owner } })).text();
      const notices = await get("/api/hosted/approvals/waiting");
      expect(JSON.parse(notices)).toMatchObject({ waiting: [{ id, hasPicture: true }] });
      expect(notices).not.toContain(image.dataUrl);
      const card = new JSDOM(await get("/approvals/" + id));
      try {
        expect(card.window.document.querySelector("figure img")?.getAttribute("src")).toBe(image.dataUrl);
        expect(card.window.document.querySelector("figcaption")?.textContent).toBe(image.alt);
      } finally { card.window.close(); }
      expect((await post("/approvals/" + id, { decision: "approve" }, owner)).status).toBe(409);
      expect(await read()).toEqual(pull);
    }
    await approveOnPage(owner, id);
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "saved", pull_id: pull.id, version: pull.version + 1 });
    expect(await call(client, "bim_apply_output", args)).not.toMatchObject({ status: "saved" });
  } finally { await client.close(); }

  const fresh = await connect(await signInAssistant(owner));
  try {
    const saved = await read();
    if (withPicture) expect(saved).toMatchObject({ threads: [{ comments: [{ image }] }] });
    const report = await run(fresh, 'ctx.report("Threads", pullRequests.get(ctx)?.threads);');
    expect(report).toMatchObject({ status: "reported", report: [{ value: [{ comments: [{
      author: { id: principal.id }, agent: { name: "Test Assistant" }, body: "Confirm the 4200 mm elevation.",
    }] }] }] });
    expect(JSON.stringify(report)).not.toContain(image.dataUrl);
    const threadId = saved.threads[0]!.id;
    const reply = await run(fresh, `pullRequests.reply(ctx, { threadId: "${threadId}", body: "Could you confirm?" });`);
    expect(reply).toMatchObject({ status: "previewed", branch_action: { threadId, version: saved.version } });
    const finding = await run(fresh, 'pullRequests.finding(ctx, { anchor: { kind: "revision", id: "0", revision: 0 }, body: "Verify height." });');
    expect(finding).toMatchObject({ status: "previewed", branch_action: { anchor: { id: "0" }, purpose: "finding", body: "Verify height." } });
    const review = await run(fresh, 'pullRequests.requestReview(ctx, { body: "Check clearances." });');
    expect(JSON.stringify(review)).toContain("Choose a pull request ready for review.");
    expect(await read()).toEqual(saved);
    expect((await app!.models.head(projectId))?.revision).toBe(0);
    expect((await app!.models.headFor(projectId, made.branch.modelId))?.revision).toBe(0);
  } finally { await fresh.close(); }
}, 120_000);

test("model pull request scripts honor the branch rule for text and a screenshot, then stop when it is withdrawn", async () => {
  const { owner, made, pull, read, client, target, source, run } = await reviewBranchFixture();
  const manager = await connect(await signInAssistant(owner), () => "accept");
  const setRule = async (mode: "none" | "each_step") => {
    const rule = await call(manager, "bim_run_script", { ...target, branch: "main", script: { source: APPROVALS_SCRIPT(mode) } });
    expect(await call(manager, "bim_apply_output", (rule.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
  };
  const preview = (body: string) => call(client, "bim_run_script", { ...target, branch: made.branch.branchId, script: { source: source(body) } });
  const apply = (p: Body) => call(client, "bim_apply_output", (p.apply_with as { args: Body }).args);
  try {
    const comment = 'pullRequests.comment(ctx, { body: "Check the upper floor tap." });';
    expect(await preview(comment)).not.toHaveProperty("lands_without_approval");
    await setRule("none");
    const onMain = await run(client, comment);
    expect(onMain).toMatchObject({ status: "previewed" });
    expect(onMain).not.toHaveProperty("lands_without_approval");
    const first = await preview(comment);
    expect(first).toMatchObject({ status: "previewed", lands_without_approval: true, nothing_changed: true });
    expect(await read()).toMatchObject({ version: pull.version, threads: [] });
    expect(await apply(first)).toMatchObject({ status: "saved", approved_by: "branch_rule", version: pull.version + 1 });

    // Exercise a real 3D capture through script parsing, the branch gate and persisted review.
    const image = {
      alt: "Water running from the tap in Walk",
      dataUrl: "data:image/png;base64," + (await readFile(path.join(REPO_ROOT, "docs/review/walk-running-water/tap-light.png"))).toString("base64"),
    };
    const saved = await read();
    const reply = { threadId: saved.threads[0]!.id, body: "Upper floor checked.", image };
    const ready = await preview(`pullRequests.reply(ctx, ${JSON.stringify(reply)});`);
    expect(ready).toMatchObject({ status: "previewed", lands_without_approval: true, nothing_changed: true });
    expect(await read()).toMatchObject({ version: saved.version, threads: saved.threads });
    expect(await apply(ready)).toMatchObject({ status: "saved", approved_by: "branch_rule", pull_id: pull.id, version: saved.version + 1 });
    const after = await read();
    expect(after).toMatchObject({ threads: [{ comments: [
      { body: "Check the upper floor tap." },
      { body: reply.body, agent: { name: "Test Assistant" }, image },
    ] }] });
    expect(await apply(ready)).not.toMatchObject({ status: "saved" });
    const next = await preview(comment);
    expect(next).toHaveProperty("lands_without_approval", true);
    await setRule("each_step");
    expect(await apply(next)).toMatchObject({ status: "not_approved" });
    expect(await read()).toMatchObject({ version: after.version, threads: after.threads });
  } finally {
    await manager.close();
    await client.close();
  }
}, 120_000);

test("a script lists which elements and fields conflict on a model pull request, and reading changes nothing", async () => {
  const email = "conflict-owner@example.test";
  const owner = await signUp(email, "Robin");
  const projectId = await makeModel(owner, "Workshop");
  const principal = await app!.db.userByEmail(email);
  if (!principal) throw new Error("No signed-in owner");
  const main = await openMain(owner, projectId, principal);
  let branch: Awaited<ReturnType<typeof openMain>> | undefined;
  const client = await connect(await signInAssistant(owner));
  try {
    // Main and the branch both rename the same level, differently.
    expect(await main.edit({ type: "create_level", levelId: "upper", name: "Upper floor", elevationMm: 4200 },
      { idempotencyKey: "conflict-upper" })).toMatchObject({ status: "saved" });
    const made = await main.request({ type: "branch_create", name: "Level names" });
    if (made.type !== "branch_saved") throw new Error("No branch");
    branch = await openMain(owner, made.branch.modelId, principal);
    expect(await branch.edit({ type: "update_level", levelId: "upper", name: "Mezzanine" },
      { idempotencyKey: "conflict-branch" })).toMatchObject({ status: "saved" });
    expect(await main.edit({ type: "update_level", levelId: "upper", name: "Level 2" },
      { idempotencyKey: "conflict-main" })).toMatchObject({ status: "saved" });
    const mainHead = (await app!.models.head(projectId)).revision;
    const branchHead = (await app!.models.headFor(projectId, made.branch.modelId))!.revision;
    const response = await fetch(base + "/api/hosted/merges", {
      method: "POST", headers: { cookie: owner, origin: base, "x-merge-user": principal.id, "content-type": "application/json" },
      body: JSON.stringify({ projectId, request: { action: "pullCreate", branchId: made.branch.branchId, title: "Rename the levels", body: "",
        draft: false, reviewerIds: [], branchHead, mainHead } }),
    });
    expect(response.status).toBe(200);
    const pull = (await response.json() as { pull: { id: string; version: number; blockers: string[] } }).pull;
    const blocker = "Resolve the merge conflicts on the branch: 1 element (upper).";
    expect(pull.blockers).toContain(blocker);

    const target = { project_id: HOSTED_PROJECT_ID, model_id: projectId };
    const source = `import { defineScript, pullRequests } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { pullRequests: "${pull.id}" }, parameters: {}, run(ctx) {
        ctx.report("Blockers", pullRequests.get(ctx)?.blockers);
        ctx.report("Conflicts", pullRequests.conflicts(ctx));
      } });`;
    expect((await call(client, "bim_check_output", { script: { source } })).status).toBe("ok");
    const read = await call(client, "bim_run_script", { ...target, script: { source } });
    expect(read).toMatchObject({ status: "reported", report: [
      { value: expect.arrayContaining([blocker]) },
      { value: [{
        elementId: "upper", elementKind: "level", elementName: "Mezzanine", kind: "both_modified",
        fields: [{ path: "name", base: "Upper floor", ours: "Level 2", theirs: "Mezzanine" }],
      }] },
    ] });
    expect(read.apply_with).toBeUndefined();

    // The shipped example's "conflicts" step, pointed at this request, gives the same list with what to settle.
    const example = await call(client, "bim_run_script", { ...target, values: { step: "conflicts" },
      script: { source: KIT_EXAMPLE_SOURCES["model-pull-requests"]!.replace("reads: { pullRequests: true }", `reads: { pullRequests: "${pull.id}" }`) } });
    expect(example).toMatchObject({ status: "reported", report: [{ value: {
      title: "Rename the levels", branchHead, targetHead: mainHead, blockers: expect.arrayContaining([blocker]), total: 1,
      conflicts: [{ id: "upper", element: "Mezzanine", kind: "both_modified", settle: expect.stringContaining("both changed Mezzanine"),
        fields: [{ path: "name", base: "Upper floor", ours: "Level 2", theirs: "Mezzanine" }] }],
    } }] });

    // Reading neither refreshed, approved nor merged anything.
    expect((await app!.models.head(projectId)).revision).toBe(mainHead);
    expect((await app!.models.headFor(projectId, made.branch.modelId))!.revision).toBe(branchHead);

    // Proposing the submitted pair again is refused before an approval is requested.
    const onBranch = { project_id: HOSTED_PROJECT_ID, model_id: made.branch.modelId };
    const propose = { source: `import { defineScript, branches } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.proposeMerge(ctx, { summary: "Again" }); } });` };
    const refusedWhileConflicting = await call(client, "bim_run_script", { ...onBranch, script: propose });
    expect(refusedWhileConflicting).toMatchObject({ status: "has_issues", nothing_changed: true });
    expect(refusedWhileConflicting.apply_with).toBeUndefined();
    expect(refusedWhileConflicting.message).toContain("already has the latest revisions");

    // Accepting the parent name leaves no differences to submit.
    expect(await branch.edit({ type: "update_level", levelId: "upper", name: "Level 2" },
      { idempotencyKey: "conflict-fix" })).toMatchObject({ status: "saved" });
    const afterFix = await call(client, "bim_run_script", { ...target, script: { source } });
    expect(afterFix).toMatchObject({ status: "reported", report: [
      { value: ["The author or owner must submit the latest revisions for approval."] }, { value: [] },
    ] });
    const empty = await call(client, "bim_run_script", { ...onBranch, script: propose });
    expect(empty).toMatchObject({ status: "has_issues", nothing_changed: true, message: expect.stringContaining("no changes to merge") });
    // An additional change allows a fresh comparison without submitting it.
    expect(await branch.edit({ type: "create_level", levelId: "roof", name: "Roof", elevationMm: 8000 },
      { idempotencyKey: "add-roof" })).toMatchObject({ status: "saved" });
    const fixedHead = (await app!.models.headFor(projectId, made.branch.modelId))!.revision;
    const ready = await call(client, "bim_run_script", { ...onBranch, script: propose });
    expect(ready).toMatchObject({ status: "previewed", approval: "ask_every_time", nothing_changed: true,
      proposal: { branch_head: fixedHead, refreshes: pull.id, pull_version: pull.version, conflicts: [] } });
    // Nothing a script did submitted, approved or merged: the stored request still describes the first revisions.
    const stored = await fetch(base + "/api/hosted/merges", {
      method: "POST", headers: { cookie: owner, origin: base, "x-merge-user": principal.id, "content-type": "application/json" },
      body: JSON.stringify({ projectId, request: { action: "pullGet", id: pull.id } }),
    });
    expect((await stored.json() as { pull: unknown }).pull).toMatchObject({ version: pull.version, branchHead, mainHead, outdated: true, canMerge: false });
    expect((await app!.models.head(projectId)).revision).toBe(mainHead);
    expect((await app!.models.headFor(projectId, made.branch.modelId))!.revision).toBe(fixedHead);
  } finally { main.close(); branch?.close(); await client.close(); }
}, 120_000);

test("standing permissions belong to one connection and require every action in a request", async () => {
  if (!app) throw new Error("Missing host");
  const email = "issuer@example.test";
  const cookie = await signUp(email, "Issuer");
  const curator = await signUp("cover@example.test", "Curator");
  confirmAddress(dataDir, email);
  confirmAddress(dataDir, "cover@example.test");
  const owner = await app.db.userByEmail(email), member = await app.db.userByEmail("cover@example.test");
  if (!owner || !member) throw new Error("Missing actors");
  const model = await makeModel(cookie, "Trust test");
  const team = "252c848a-d65e-4412-8a21-4b5c8752ad15";
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), {
    id: team, name: "Studio", ownerId: owner.id, memberId: member.id, modelId: model, role: "view",
  });
  const token = await signInAssistant(cookie), delegateToken = await signInAssistant(curator);
  const endpoint = async (user: string) => {
    const [grant] = await app!.db.assistantGrantsOf(user);
    if (!grant) throw new Error("Missing grant");
    return "/connect/assistants/" + grant.id + "/permissions";
  };
  const ownerPath = await endpoint(owner.id), delegatePath = await endpoint(member.id);
  const form = (user: string, path: string, allow: string[], previous = "initial") => fetch(base + path, {
    method: "POST", redirect: "manual", headers: { origin: base, cookie: user },
    body: new URLSearchParams([["previous", previous], ...allow.map(action => ["allow", action])]),
  });
  const page = async (user: string) => (await fetch(base + "/connect", { headers: { cookie: user } })).text();
  expect(await page(curator)).toContain('action="/connect/permissions"');
  expect((await form(cookie, delegatePath, ["cover"])).status).toBe(404);
  expect((await form(curator, delegatePath, ["unknown"])).status).toBe(409);
  expect((await form(curator, delegatePath, ["cover"])).status).toBe(303);
  expect((await form(curator, delegatePath, [])).status).toBe(409);
  expect((await form(cookie, ownerPath, ["save", "publish", "withdraw", "unshare"])).status).toBe(303);
  const prompts: string[] = [];
  const author = await connect(token, msg => { prompts.push(msg); return "accept"; });
  let delegate = await connect(delegateToken, () => "decline");
  const other = await connect(await signInAssistant(cookie), () => "decline");
  const script = { source: KIT_EXAMPLE_SOURCES["showcase-release"], reads: {} };
  const access = { key: "host.model-access", version: "1" };
  const run = (who: Client, values: Body, host = false) =>
    call(who, "bim_run_script", { model_id: model, script: host ? access : script, values });
  const apply = (who: Client, preview: Body) => call(who, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  try {
    const reference = (client: Client) => call(client, "bim_script_reference", { search: "assistant permissions" });
    const info = await reference(delegate);
    expect(info.actions).toContainEqual(expect.objectContaining({ action: "cover", allowedWithoutAsking: true }));
    const settings = new URL(String(info.settingsUrl));
    expect(settings.origin + settings.pathname).toBe(base + "/connect");
    expect(await page(curator)).toContain('id="' + settings.hash.slice(1) + '"');
    expect(JSON.stringify(info)).not.toContain(delegatePath.split("/")[3]);
    expect((await reference(author)).settingsUrl).not.toEqual((await reference(other)).settingsUrl);
    const save = { step: "save", title: "Synthetic", organization: team, requestId: "99b3c0ea-2018-47cc-85f8-5527c2d31bcb" };
    expect(await apply(other, await run(other, save))).toMatchObject({ status: "refused" });
    const ready = await run(author, save);
    expect(ready).toMatchObject({ showcase: { standingApproval: true } });
    const saved = await apply(author, ready);
    expect(saved).toMatchObject({ status: "saved", showcase: { standingApproval: true } });
    const { id } = saved.showcase as { id: string };
    expect(prompts).toHaveLength(0);
    const unlisted = await run(author, { step: "publish", id, consent: true });
    expect(unlisted).toMatchObject({ showcase: { standingApproval: true } });
    const published = await apply(author, await run(author, { step: "publish", id, consent: true, listed: true }));
    const { link, url } = published.showcase as { link: string; url: string };
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Make this saved walkthrough public");
    const upload = { model_id: model, script: { key: "host.cover-upload", version: "1" } };
    const stage = (version: string) => call(delegate, "bim_run_script", { ...upload, values: {
      id: link, link, coverVersion: version, part0: Buffer.from(encodePng(Buffer.alloc(48 * 27 * 3, 120), 48, 27)).toString("base64"),
    } });
    expect(await stage("original")).toMatchObject({ status: "refused" });
    const policy = { admin: [], manager: [], member: ["covers" as const] };
    expect(await app.db.organizations.change(owner.id, { action: "roles", team, previous: null, policy })).toBe(true);
    const staged = await stage("original");
    expect(staged.status).toBe("staged");
    const preview = await run(delegate, staged.values as Body);
    expect(preview).toMatchObject({ showcase: { standingApproval: true, delegated: true } });
    await delegate.close();
    delegate = await connect(delegateToken, () => "decline");
    const changed = await apply(delegate, preview);
    expect(changed).toMatchObject({ status: "saved", showcase: { standingApproval: true, customCover: true } });
    const version = (changed.showcase as { coverVersion: string }).coverVersion;
    const next = await run(delegate, (await stage(version)).values as Body);
    const html = await page(curator);
    const previous = html.match(/name="previous\.[a-f0-9-]{36}" value="([a-f0-9-]{36})"/)?.[1];
    if (!previous) throw new Error("Missing permission version");
    expect((await form(curator, delegatePath, [], previous)).status).toBe(303);
    expect((await reference(delegate)).actions).toContainEqual(expect.objectContaining({ action: "cover", allowedWithoutAsking: false }));
    expect(await apply(delegate, next)).toMatchObject({ status: "refused" });
    expect((await fetch(url + "/poster")).status).toBe(200);
    const withdraw = await run(author, { step: "withdraw", id, link });
    expect(await apply(author, withdraw)).toMatchObject({ status: "saved", showcase: { link: null, standingApproval: true } });
    expect((await fetch(url + "/poster")).status).toBe(404);
    const remove = { action: "share", organization: team, previous: "view", grant: "none" };
    expect(await apply(author, await run(author, remove, true))).toMatchObject({ status: "saved", standingApproval: true });
    expect(prompts).toHaveLength(1);
    const add = await run(author, { ...remove, grant: "view", previous: "none" }, true);
    expect(await apply(author, add)).toMatchObject({ status: "saved" });
    expect(prompts).toHaveLength(2);
  } finally {
    await delegate.close();
    await author.close();
    await other.close();
  }
}, 300_000);

test("showcase releases go through owner approval, reconnect and withdrawal over /mcp", async () => {
  if (!app) throw new Error("Missing host");
  const email = "publisher@example.test";
  const cookie = await signUp(email, "Publisher");
  confirmAddress(dataDir, email);
  const actor = await app.db.userByEmail(email);
  if (!actor) throw new Error("Missing owner");
  const model = await makeModel(cookie, "Private building");
  const other = await signUp("other@example.test", "Collaborator");
  const member = await app.db.userByEmail("other@example.test");
  if (!member) throw new Error("Missing member");
  const team = "252c848a-d65e-4412-8a21-4b5c8752ad15";
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), { id: team, name: "Sample office", ownerId: actor.id, memberId: member.id, modelId: model, role: "edit" });
  const token = await signInAssistant(cookie);
  const prompts: string[] = [];
  let client = await connect(token, msg => { prompts.push(msg); return "accept"; });
  const collaborator = await connect(await signInAssistant(other));
  const script = { source: KIT_EXAMPLE_SOURCES["showcase-release"], reads: {} };
  const run = (values: Body, who = client) => call(who, "bim_run_script", { model_id: model, script, values });
  const apply = (preview: Body) => call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const feed = (query = "") => fetch(base + "/api/showcases" + query).then(r => r.text());
  const portfolio = "?organization=" + team;
  try {
    expect(await call(client, "bim_check_output", { script })).toMatchObject({ status: "ok", findings: [] });
    expect(await run({}, collaborator)).toMatchObject({ status: "refused" });
    const save = await run({ step: "save", title: "Synthetic tour", organization: team, requestId: "cc942510-bdaf-43da-963f-a7e24483ca4e" });
    expect(save).toMatchObject({ status: "previewed", showcase: { company: "Sample office" } });
    expect(await run({})).toMatchObject({ showcase: { releases: [] } });
    expect(prompts).toHaveLength(0);
    const saved = await apply(save);
    expect(saved).toMatchObject({ status: "saved", showcase: { link: null } });
    expect(prompts[0]).toContain("This snapshot stays private. Publishing it requires separate approval.");
    const { id } = saved.showcase as { id: string };
    expect(await apply(save)).toMatchObject({ showcase: { id } });
    expect(prompts).toHaveLength(1);
    const publish = await run({ step: "publish", id, consent: true, listed: true, portfolio: true });
    expect(publish).toMatchObject({ status: "previewed" });
    expect(await feed()).toBe("[]");
    expect(await feed(portfolio)).toBe("[]");
    const published = await apply(publish);
    expect(published).toMatchObject({ status: "saved", showcase: { id, portfolio: true, listed: true } });
    expect(prompts[1]).toContain("Make this saved walkthrough public, including its cover");
    expect(prompts[1]).not.toContain("included drawings");
    expect(prompts[1]).toContain("Anyone with the link");
    expect(prompts[1]).toContain("Mutiny BIM homepage: Yes");
    expect(prompts[1]).toContain("Company portfolio: Yes");
    const { link, url } = published.showcase as { link: string; url: string };
    expect(published.showcase).toMatchObject({ embed: expect.stringContaining(url) });
    expect(await feed()).toContain(link);
    expect(await feed(portfolio)).toContain(link);
    expect((await fetch(url + "/walk")).status).toBe(200);
    await client.close();
    client = await connect(token, msg => { prompts.push(msg); return "accept"; });
    expect(await run({})).toMatchObject({ showcase: { releases: [{ link, id }] } });
    const withdraw = await run({ step: "withdraw", id, link });
    expect(await apply(withdraw)).toMatchObject({ status: "saved", showcase: { link: null, listed: false, portfolio: false } });
    expect(await apply(publish)).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(3);
    expect(await feed()).toBe("[]");
    expect(await feed(portfolio)).toBe("[]");
    expect((await fetch(url + "/walk")).status).toBe(404);
  } finally {
    await client.close();
    await collaborator.close();
  }
}, 300_000);

test("a company owner with view access approves a public cover on the web without gaining model or release controls", async () => {
  // Rendering the approval page and submitting its form can outlast the
  // short test default on a loaded worker. Keep the real approval flow.
  await app?.close();
  await start(15_000);
  if (!app) throw new Error("Missing host");
  const { db, models } = app;
  const publisher = await signUp("author@example.test", "Publisher");
  const company = await signUp("portfolio@example.test", "Company owner");
  confirmAddress(dataDir, "author@example.test");
  confirmAddress(dataDir, "portfolio@example.test");
  const author = await db.userByEmail("author@example.test");
  const delegate = await db.userByEmail("portfolio@example.test");
  if (!author || !delegate) throw new Error("Missing accounts");
  const model = await makeModel(publisher, "Shared project");
  const team = "252c848a-d65e-4412-8a21-4b5c8752ad15";
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), {
    id: team, name: "Studio", ownerId: delegate.id, memberId: author.id, modelId: model, role: "view",
  });
  const { members } = await db.organizations.read(delegate.id, undefined, true);
  expect(await db.organizations.change(delegate.id, { action: "assignRole", team, person: author.id,
    since: members.find(m => m.id === author.id)!.since, previous: "member:", role: "manager", policy: null })).toBe(true);
  expect((await db.accessTo(delegate.id, model))?.access).toBe("view");

  const { main } = await models.host(model);
  expect((await main.sequencer.submit({
    actor: { id: author.id, name: "Publisher", kind: "human" }, idempotencyKey: "wall",
    baseRevision: (await models.head(model)).revision,
    command: commandSchema.parse({ type: "create_element", elementId: "public-wall", kind: "wall", levelId: "level-1",
      size: { thicknessMm: 200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } }),
  })).status).toBe("committed");
  const revision = (await models.head(model)).revision;
  const route = "/models/" + model + "/releases";
  const page = () => fetch(base + route, { headers: { cookie: publisher } }).then(r => r.text());
  expect((await post(route, { action: "save", revision: String(revision), title: "Gallery", description: "",
    organization: team, slug: "", file: "" }, publisher)).status).toBe(303);
  const id = (await page()).match(/showcase-preview\/([a-f0-9-]+)/)?.[1];
  if (!id) throw new Error("Missing private release");
  expect((await post(route, { id, action: "publish", consent: "yes", portfolio: "yes" }, publisher)).status).toBe(303);
  const link = (await page()).match(/showcase\/([a-f0-9-]+)/)?.[1];
  if (!link) throw new Error("Missing public link");

  const viewer = await connect(await signInAssistant(company));
  const script = { source: KIT_EXAMPLE_SOURCES["showcase-release"], reads: {} };
  const run = (values: Body) => call(viewer, "bim_run_script", { model_id: model, script, values });
  const apply = (preview: Body) => call(viewer, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  try {
    const status = await run({});
    expect(status).toMatchObject({ status: "reported", showcase: {
      delegated: true, releases: [{ id: link, link, coverVersion: "original" }], files: [], covers: [], organizations: [],
    } });
    expect(JSON.stringify(status)).not.toContain(id);
    const values = { step: "cover", id: link, link, source: "auto", coverVersion: "original", consent: true };
    expect(await run({ ...values, id })).toMatchObject({ status: "refused" });
    expect(await run({ ...values, source: "render", file: "private-render" })).toMatchObject({ status: "refused" });
    expect(await run({ step: "withdraw", id, link })).toMatchObject({ status: "refused" });

    const change = await run(values);
    expect(change).toMatchObject({ status: "previewed", showcase: { delegated: true, link, id: link } });
    expect(JSON.stringify(change)).not.toContain(id);
    const applying = apply(change);
    const approval = await waitingApproval(company, 400);
    const approvalPage = await (await fetch(base + "/approvals/" + approval, { headers: { cookie: company } })).text();
    expect(approvalPage).toContain("Change a public showcase cover");
    expect(approvalPage).toContain(link);
    expect(approvalPage).not.toContain(id);
    await approveOnPage(company, approval);
    const applied = await applying;
    expect(applied).toMatchObject({ status: "saved", showcase: { delegated: true, id: link, link } });
    expect(JSON.stringify(applied)).not.toContain(id);
    expect(await run(values)).toMatchObject({ status: "refused" });
    expect((await fetch(base + "/showcase/" + link + "/poster")).status).toBe(200);

    const edit = await call(viewer, "bim_run_script", { model_id: model, script: {
      source: LEVEL_SCRIPT("forbidden-level", "Forbidden", 5400), reads: { levels: true },
    } });
    expect(JSON.stringify(await apply(edit))).toContain("view-only");
    expect((await models.head(model)).revision).toBe(revision);
  } finally { await viewer.close(); }
}, 300_000);

test("staged showcase PNGs stay private until owner or delegate approval over /mcp", async () => {
  // Rendering the approval page and submitting its form can outlast the
  // short test default on a loaded worker. Keep the real approval flow.
  await app?.close();
  await start(15_000);
  if (!app) throw new Error("Missing host");
  const { db, models } = app;
  const owner = await signUp("artist@example.test", "Artist");
  const viewer = await signUp("curator@example.test", "Curator");
  confirmAddress(dataDir, "artist@example.test");
  confirmAddress(dataDir, "curator@example.test");
  const artist = await db.userByEmail("artist@example.test");
  const curator = await db.userByEmail("curator@example.test");
  if (!artist || !curator) throw new Error("Missing accounts");
  const model = await makeModel(owner, "Synthetic gallery");
  const revision = (await models.head(model)).revision;
  const team = "252c848a-d65e-4412-8a21-4b5c8752ad15";
  seedTeamShare(path.join(dataDir, "accounts.sqlite"), {
    id: team, name: "Studio", ownerId: artist.id, memberId: curator.id, modelId: model, role: "view",
  });
  const prompts: string[] = [];
  const author = await connect(await signInAssistant(owner), msg => { prompts.push(msg); return "accept"; });
  const token = await signInAssistant(viewer);
  let delegate = await connect(token);
  const script = { source: KIT_EXAMPLE_SOURCES["showcase-release"], reads: {} };
  const run = (who: Client, values: Body) => call(who, "bim_run_script", { model_id: model, script, values });
  const apply = (who: Client, preview: Body) => call(who, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const upload = { model_id: model, script: { key: "host.cover-upload", version: "1" } };
  type Target = { id: string; link: string; coverVersion: string };
  const inline = new Map<string, Buffer>();
  const stage = (who: Client, target: Target, shade: number) => {
    const png = encodePng(Buffer.alloc(48 * 27 * 3, shade), 48, 27, { Comment: "private-tag".repeat(40) });
    const values: Record<string, string> = { ...target };
    Buffer.from(png).toString("base64").match(/.{1,400}/g)!.forEach((v, i) => { values["part" + i] = v; });
    return who.callTool({ name: "bim_run_script", arguments: { ...upload, values } }).then(result => {
      const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
      const info: Body = JSON.parse(content[0]?.text ?? "{}");
      const image = content.find(part => part.type === "image");
      if (info.status === "staged") {
        expect(image?.mimeType).toBe("image/png");
        expect(image?.data).toBeTruthy();
        inline.set(String(info.file), Buffer.from(image?.data ?? "", "base64"));
      } else expect(image).toBeUndefined();
      return info;
    });
  };
  const read = async (url: string, cookie = "") => {
    const response = await fetch(url, { headers: { cookie } });
    expect(response.headers.get("content-type")).toBe("image/png");
    return Buffer.from(await response.arrayBuffer());
  };
  const prepare = async (who: Client, cookie: string, target: Target, shade: number) => {
    const result = await stage(who, target, shade);
    expect(result).toMatchObject({ status: "staged", nothing_changed: true });
    expect(result.apply_with).toBeUndefined();
    const { file, renderPreview } = result;
    if (typeof file !== "string" || typeof renderPreview !== "string") throw new Error("Missing upload reference");
    expect((await fetch(renderPreview, { redirect: "manual" })).ok).toBe(false);
    expect((await fetch(renderPreview, { headers: { cookie: cookie === owner ? viewer : owner } })).ok).toBe(false);
    const image = await read(renderPreview, cookie);
    expect(inline.get(file)?.equals(image)).toBe(true);
    expect(image.includes("private-tag")).toBe(false);
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([960, 540]);
    expect(result.values).toMatchObject({ ...target, step: "cover", source: "upload", file });
    const preview = await run(who, result.values as Body);
    expect(preview).toMatchObject({ status: "previewed", nothing_changed: true, showcase: { renderPreview } });
    expect(JSON.stringify([result, preview])).not.toMatch(/iVBORw0KGgo|part0/);
    return { preview, image, renderPreview };
  };
  try {
    expect(await call(author, "bim_script_reference", { search: "cover-upload" })).toMatchObject({ script: upload.script });
    expect(await call(author, "bim_check_output", upload)).toMatchObject({ ok: true });
    const save = await apply(author, await run(author, {
      step: "save", title: "Synthetic", organization: team, requestId: "cc942510-bdaf-43da-963f-a7e24483ca4e",
    }));
    const draft = { id: (save.showcase as { id: string }).id, link: "", coverVersion: "original" };
    expect(await stage(delegate, draft, 50)).toMatchObject({ status: "refused" });
    const first = await prepare(author, owner, draft, 80);
    const args = (first.preview.apply_with as { args: Body }).args;
    expect(await call(author, "bim_apply_output", { ...args, script: upload.script })).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(1);
    const changed = await apply(author, first.preview);
    expect(changed).toMatchObject({ status: "saved", showcase: { link: null, customCover: true } });
    expect(prompts[1]).toContain(first.renderPreview);
    const { id, coverVersion } = changed.showcase as { id: string; coverVersion: string };
    expect(id).not.toBe(draft.id);
    const published = await apply(author, await run(author, { step: "publish", id, consent: true, listed: true, portfolio: true }));
    const { link, url } = published.showcase as { link: string; url: string };
    const poster = () => read(url + "/poster");
    expect((await poster()).equals(first.image)).toBe(true);
    const publicCover = { id: link, link, coverVersion };
    expect(await stage(delegate, publicCover, 100)).toMatchObject({ status: "refused" });
    const policy = { admin: [], manager: [], member: ["covers" as const] };
    expect(await db.organizations.change(artist.id, { action: "roles", team, previous: null, policy })).toBe(true);
    expect(await stage(delegate, { ...publicCover, id }, 100)).toMatchObject({ status: "refused" });
    const next = await prepare(delegate, viewer, publicCover, 120);
    expect(JSON.stringify(next.preview)).not.toContain(id);
    await delegate.close();
    delegate = await connect(token);
    const saving = apply(delegate, next.preview);
    const approval = await waitingApproval(viewer, 400);
    const page = await fetch(base + "/approvals/" + approval, { headers: { cookie: viewer } });
    expect(await page.text()).toContain(`src="${new URL(next.renderPreview).pathname}"`);
    expect((await poster()).equals(first.image)).toBe(true);
    await approveOnPage(viewer, approval);
    const saved = await saving;
    expect(saved).toMatchObject({ status: "saved", showcase: { delegated: true, link, customCover: true } });
    expect((await fetch(next.renderPreview, { headers: { cookie: viewer } })).status).toBe(404);
    expect((await poster()).equals(next.image)).toBe(true);
    expect((await models.head(model)).revision).toBe(revision);
    expect(await stage(delegate, publicCover, 140)).toMatchObject({ status: "refused" });

    const current = { ...publicCover, coverVersion: (saved.showcase as { coverVersion: string }).coverVersion };
    const stale = await prepare(delegate, viewer, current, 150);
    const outdated = apply(delegate, stale.preview);
    const oldApproval = await waitingApproval(viewer, 400);
    // Main changes independently while the person reviews the image. The release stays pinned.
    const { main } = await models.host(model);
    expect(await main.sequencer.submit({
      idempotencyKey: "raise-main", baseRevision: revision,
      actor: { id: artist.id, name: artist.display_name, kind: "human" },
      command: { type: "create_level", levelId: "roof", name: "Roof", elevationMm: 8000 },
    })).toMatchObject({ status: "committed" });
    await approveOnPage(viewer, oldApproval);
    expect(await outdated).toMatchObject({ status: "refused" });
    expect((await poster()).equals(next.image)).toBe(true);

    const last = await prepare(delegate, viewer, current, 160);
    const applying = apply(delegate, last.preview);
    const pending = await waitingApproval(viewer, 400);
    expect(await db.organizations.change(artist.id, { action: "roles", team, previous: policy, policy: { ...policy, member: [] } })).toBe(true);
    await approveOnPage(viewer, pending);
    expect(await applying).toMatchObject({ status: "refused" });
    expect((await fetch(last.renderPreview, { headers: { cookie: viewer } })).ok).toBe(false);
    expect((await poster()).equals(next.image)).toBe(true);
    expect((await models.head(model)).revision).toBe(revision + 1);
  } finally {
    await author.close();
    await delegate.close();
  }
}, 300_000);

// Opt both connections into all model and company rules. Personal invitations
// and copies must still ask the person who is acting on each connection.
async function withCompanyPermissions(cookie: string, email: string) {
  const token = await signInAssistant(cookie);
  const user = await app?.db.userByEmail(email);
  if (!app || !user) throw new Error("Missing account");
  const [grant] = await app.db.assistantGrantsOf(user.id);
  if (!grant) throw new Error("Missing connection");
  const form = new URLSearchParams({ previous: "initial" });
  for (const action of ["create", "view", "edit", "unshare", "removeEdit"]) form.append("allow", action);
  const saved = await fetch(base + "/connect/assistants/" + grant.id + "/permissions", {
    method: "POST", redirect: "manual", headers: { origin: base, cookie }, body: form,
  });
  expect(saved.status).toBe(303);
  return token;
}

test("hosted model access requires separate approvals to send and answer a personal invitation", async () => {
  if (!app) throw new Error("Missing host");
  const { db } = app;
  const sender = "architect@example.test", email = "engineer@example.test";
  const owner = await signUp(sender, "Architect"), recipient = await signUp(email, "Engineer");
  confirmAddress(dataDir, sender);
  confirmAddress(dataDir, email);
  const person = await db.userByEmail(email);
  if (!person) throw new Error("Missing recipient");
  const recipientId = person.id;
  const modelId = await makeModel(owner, "Architecture");
  const prompts: string[] = [];
  const architect = await connect(await withCompanyPermissions(owner, "architect@example.test"), message => { prompts.push(message); return "accept"; });
  const engineer = await connect(await withCompanyPermissions(recipient, email));
  const script = { key: "host.model-access", version: "1" };
  const run = (client: Client, model_id: string, values: Body) => call(client, "bim_run_script", { model_id, script, values });
  const inbox = () => run(engineer, "new", { action: "inbox" });
  const outgoing = () => run(architect, modelId, { action: "outgoing" });
  const args = (preview: Body) => (preview.apply_with as { args: Body }).args;
  const apply = (client: Client, preview: Body) => call(client, "bim_apply_output", args(preview));
  const invite = { action: "invite", email: "  ENGINEER@example.test ", role: "view" };
  const answer = (invitationId: string, decision: string) => ({ action: "answerInvite", invitationId, answer: decision });
  async function send() {
    const preview = await run(architect, modelId, invite);
    expect(preview).not.toHaveProperty("standingApproval");
    expect(preview).toMatchObject({ status: "previewed", modelAccess: { modelId, email, role: "view" } });
    expect(await inbox()).toMatchObject({ modelAccess: { invitations: [] } });
    expect(await call(architect, "bim_apply_output", { ...args(preview), values: { ...invite, email, role: "edit" } }))
      .toMatchObject({ status: "refused" });
    const saved = await apply(architect, preview);
    expect(saved).toMatchObject({ status: "saved", modelAccess: { invitationId: expect.any(String), email } });
    const { invitationId } = saved.modelAccess as { invitationId: string };
    const sent = await outgoing(), received = await inbox();
    const details = { invitationId, role: "view", expiresAt: expect.anything() };
    expect(sent).toMatchObject({ status: "reported", modelAccess: { invitations: [{ ...details, email }] } });
    expect(received).toMatchObject({ status: "reported", modelAccess: { invitations: [{
      ...details, modelId, name: "Architecture", inviter: expect.any(String),
    }] } });
    expect(JSON.stringify([preview, saved, sent, received])).not.toMatch(/token|\/invitations\//i);
    expect(await db.accessTo(recipientId, modelId)).toBeNull();
    return invitationId;
  }
  async function approve(preview: Body) {
    expect(await apply(engineer, preview)).toMatchObject({ message: expect.stringContaining("/approvals/") });
    const id = await waitingApproval(recipient);
    const page = await (await fetch(base + "/approvals/" + id, { headers: { cookie: recipient } })).text();
    expect(page).toContain("Architecture");
    expect(page).toContain("view only");
    await post("/approvals/" + id, { decision: "approve" }, recipient);
  }
  try {
    expect(await call(engineer, "bim_script_reference", { search: "invitations" })).toMatchObject({
      script, inbox: { args: { model_id: "new" } }, invite: { args: { values: { action: "invite" } } },
    });
    expect(await run(architect, "new", invite)).toMatchObject({ status: "refused" });
    expect(await run(engineer, modelId, { action: "inbox" })).toMatchObject({ status: "refused" });
    const first = await send();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain(email);
    expect(await run(architect, "new", answer(first, "accept"))).toMatchObject({ status: "refused" });
    const stale = await run(engineer, "new", answer(first, "accept"));
    expect(await apply(architect, stale)).toMatchObject({ status: "refused" });
    await approve(stale);
    const cancel = await run(architect, modelId, { action: "cancelInvite", invitationId: first });
    expect(await apply(architect, cancel)).toMatchObject({ status: "saved" });
    expect(await inbox()).toMatchObject({ modelAccess: { invitations: [] } });
    const second = await send();
    expect(second).not.toBe(first);
    expect(await apply(engineer, stale)).toMatchObject({ status: "refused" });
    const decline = await run(engineer, "new", answer(second, "decline"));
    await approve(decline);
    expect(await apply(engineer, decline)).toMatchObject({ status: "saved", modelAccess: { answer: "decline" } });
    expect(await outgoing()).toMatchObject({ modelAccess: { invitations: [] } });
    const third = await send();
    const accept = await run(engineer, "new", answer(third, "accept"));
    await approve(accept);
    expect(await db.accessTo(recipientId, modelId)).toBeNull();
    expect(await apply(engineer, accept)).toMatchObject({ status: "saved", modelAccess: { modelId, answer: "accept" } });
    expect((await db.accessTo(recipientId, modelId))?.access).toBe("view");
    expect(await apply(engineer, accept)).toMatchObject({ status: "refused" });
    expect(await run(engineer, modelId, { action: "outgoing" })).toMatchObject({ status: "refused" });
    expect(await run(engineer, modelId, { ...invite, email: "viewer@example.test", role: "edit" })).toMatchObject({ status: "refused" });
    expect(await run(engineer, modelId, { ...invite, email: "viewer@example.test" })).toMatchObject({ status: "previewed" });
    expect(prompts).toHaveLength(4);
  } finally {
    await engineer.close();
    await architect.close();
  }
}, 120_000);

test("hosted model access lets a viewer approve an independent fork only while the owner's exact permission holds", async () => {
  if (!app) throw new Error("Missing host");
  const owner = await signUp("architect@example.test", "Architect");
  const email = "engineer@example.test";
  const viewer = await signUp(email, "Engineer");
  const modelId = await makeModel(owner, "Architecture");
  await shareByInvitation(base, dataDir, { owner, recipient: viewer, modelId, email, role: "view" });
  const before = await app.models.head(modelId);
  const { revision } = before;
  const prompts: string[] = [];
  const architect = await connect(await withCompanyPermissions(owner, "architect@example.test"), message => { prompts.push(message); return "accept"; });
  const engineer = await connect(await withCompanyPermissions(viewer, email));
  const script = { key: "host.model-access", version: "1" };
  const run = (client: Client, values: Body = { action: "forkStatus" }) =>
    call(client, "bim_run_script", { script, model_id: modelId, values });
  const args = (result: Body) => (result.apply_with as { args: Body }).args;
  const apply = (client: Client, result: Body) => call(client, "bim_apply_output", args(result));
  try {
    expect(await call(engineer, "bim_script_reference", { search: "fork" })).toMatchObject({
      script, forkStatus: { args: { values: { action: "forkStatus" } } }, fork: { args: { values: { action: "fork" } } },
    });
    const status = await run(architect);
    expect(status).toMatchObject({ status: "reported", modelAccess: {
      revision, access: "owner", shares: [{ email, permission: null }],
    } });
    const [{ recipientId, grantId }] = (status.modelAccess as { shares: [{ recipientId: string; grantId: string }] }).shares;
    const initial = await run(engineer);
    expect(initial).toMatchObject({ status: "reported", modelAccess: { access: "view", permission: null } });
    expect(initial.modelAccess).not.toHaveProperty("shares");
    const allow = { action: "allowFork", recipientId, grantId, revision };
    const fork = { action: "fork", revision, name: "Mechanical design", requestId: "172b380c-884d-46cf-a18d-425cc075342c" };
    expect(await run(engineer, allow)).toMatchObject({ status: "refused" });
    expect(await run(engineer, fork)).toMatchObject({ status: "refused" });
    // A stopped permission must also retire an earlier script approval on the same share.
    const pending = await connect(await signInAssistant(owner));
    try {
      const old = await run(pending, allow);
      expect(await apply(pending, old)).toMatchObject({ message: expect.stringContaining("/approvals/") });
      await post("/approvals/" + await waitingApproval(owner), { decision: "approve" }, owner);
      const route = `/models/${modelId}/fork-permission`;
      const form = { recipient: recipientId, grant_id: grantId, source_revision: String(revision) };
      expect((await post(route, { ...form, action: "allow" }, owner)).status).toBe(303);
      const allowed = (await run(engineer)).modelAccess as { permission: { permissionId: string } };
      expect((await post(route, { ...form, action: "revoke", fork_permission: allowed.permission.permissionId }, owner)).status).toBe(303);
      expect(await apply(pending, old)).toMatchObject({ status: "refused" });
    } finally { await pending.close(); }
    const grant = await run(architect, allow);
    expect(grant).toMatchObject({ status: "previewed", modelAccess: { email, revision } });
    expect(await run(engineer)).toMatchObject({ modelAccess: { permission: null } });
    expect(await apply(architect, grant)).toMatchObject({ status: "saved" });
    expect(prompts[0]).toContain(email);
    expect(prompts[0]).toContain("Architecture");
    const shared = await run(engineer);
    expect(shared).toMatchObject({ modelAccess: { permission: { permissionId: expect.any(String), revision } } });
    expect(shared.modelAccess).not.toHaveProperty("upstream");
    const { permissionId } = (shared.modelAccess as { permission: { permissionId: string } }).permission;
    expect(await run(engineer, fork)).toMatchObject({ status: "refused" });
    const preview = await run(engineer, { ...fork, permissionId });
    expect(preview).not.toHaveProperty("standingApproval");
    expect(preview).toMatchObject({ status: "previewed", modelAccess: { sourceId: modelId, recipientId, grantId, permissionId } });
    expect(await call(engineer, "bim_apply_output", { ...args(preview), values: fork })).toMatchObject({ status: "refused" });
    expect(await apply(engineer, preview)).toMatchObject({ message: expect.stringContaining("/approvals/") });
    expect(await app.db.countModelsOf(recipientId)).toBe(0);
    const approval = await waitingApproval(viewer);
    const page = await (await fetch(base + "/approvals/" + approval, { headers: { cookie: viewer } })).text();
    expect(page).toContain("Architecture");
    expect(page).toContain(fork.name);
    expect(page).toContain(`revision ${revision}`);
    await post("/approvals/" + approval, { decision: "approve" }, viewer);
    const saved = await apply(engineer, preview);
    expect(saved).toMatchObject({ status: "saved", modelAccess: { name: fork.name, url: expect.any(String) } });
    const copy = (saved.modelAccess as { modelId: string }).modelId;
    expect((await app.db.accessTo(recipientId, copy))?.access).toBe("owner");
    expect((await app.db.accessTo(recipientId, modelId))?.access).toBe("view");
    expect(await app.models.head(modelId)).toEqual(before);
    expect(await apply(engineer, preview)).toMatchObject({ status: "refused" });

    expect(await call(engineer, "bim_script_reference", { search: "upstream changes" })).toMatchObject({
      script, forkStatus: { args: { values: { action: "forkStatus" } } },
    });
    const readCopy = () => call(engineer, "bim_run_script", { script, model_id: copy, values: { action: "forkStatus" } });
    expect(await readCopy()).toMatchObject({ status: "reported", nothing_changed: true, modelAccess: {
      upstream: { modelId, name: "Architecture", revision, head: revision, revisionsSinceFork: 0 },
    } });

    // Even an approved, unused preview cannot follow a replacement permission on the same share.
    const another = await run(engineer, { ...fork, permissionId, requestId: "b671c1e3-85c4-4d98-82a8-0008ce800adf" });
    expect(await apply(engineer, another)).toMatchObject({ message: expect.stringContaining("/approvals/") });
    await post("/approvals/" + await waitingApproval(viewer), { decision: "approve" }, viewer);
    const stop = await run(architect, { ...allow, action: "stopFork", permissionId });
    expect(await apply(architect, stop)).toMatchObject({ status: "saved" });
    expect(await run(engineer)).toMatchObject({ modelAccess: { permission: null, access: "view" } });
    expect(await apply(architect, await run(architect, allow))).toMatchObject({ status: "saved" });
    expect(prompts).toHaveLength(3);
    expect(await apply(engineer, another)).toMatchObject({ status: "refused" });
    expect(await app.db.countModelsOf(recipientId)).toBe(1);
    expect((await app.db.accessTo(recipientId, copy))?.access).toBe("owner");
    expect((await post(`/models/${modelId}/share/${recipientId}/delete`, {}, owner)).status).toBe(200);
    expect(await readCopy()).toMatchObject({ status: "reported", modelAccess: { upstream: null } });
  } finally {
    await engineer.close();
    await architect.close();
  }
}, 120_000);

async function companyFixture() {
  if (!app) throw new Error("Missing host");
  const { db } = app;
  async function account(name: string) {
    const email = name + "@example.test";
    const cookie = await signUp(email, name);
    confirmAddress(dataDir, email);
    const user = await db.userByEmail(email);
    if (!user) throw new Error("Missing account");
    return { cookie, email, id: user.id };
  }
  const owner = await account("director");
  const designer = await account("designer");
  const guest = await account("engineer");
  const org = db.organizations;
  async function company(name: string, member: typeof designer) {
    const team = randomUUID();
    const id = randomUUID();
    expect(await org.change(owner.id, { action: "create", team, name })).toBe(true);
    expect(await org.change(owner.id, { action: "invite", team, invitations: [{ id, email: member.email }] })).toBe(true);
    expect(await org.change(member.id, { action: "accept", id })).toBe(true);
    return team;
  }
  const team = await company("Studio", designer);
  const seat = (await org.read(owner.id, undefined, true)).members.find(m => m.id === designer.id)!;
  const role = (previous: string, role: "admin" | "manager") => org.change(owner.id, {
    action: "assignRole", team, person: designer.id, since: seat.since, previous, role, policy: null,
  });
  const script = { key: "host.model-access", version: "1" };
  const run = (client: Client, model_id: string, values: Body = { action: "companyStatus" }) =>
    call(client, "bim_run_script", { script, model_id, values });
  const apply = (client: Client, preview: Body) => {
    expect(preview).toMatchObject({ status: "previewed", nothing_changed: true });
    expect(preview.standingApproval).toBeUndefined();
    return call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  };
  return { db, owner, designer, guest, team, company, role, script, run, apply };
}

async function legacyStudio(enrolled = false) {
  const studio = await companyFixture();
  const { db, owner, designer, guest, team } = studio;
  if (enrolled) expect(await studio.role("member:", "admin")).toBe(true);
  const id = randomUUID();
  expect(await db.organizations.change(owner.id, { action: "invite", team, invitations: [{ id, email: guest.email }] })).toBe(true);
  expect(await db.organizations.change(guest.id, { action: "accept", id })).toBe(true);
  await post("/models", { name: "Original studio project", audience: "edit:" + team, start: "blank" }, designer.cookie);
  const model = (await db.modelsOf(designer.id))[0]!.id;
  const sql = new DatabaseSync(path.join(dataDir, "accounts.sqlite"));
  try {
    const joined = "2026-10-01T00:00:00.000Z";
    const created = "2026-11-12T00:00:00.000Z";
    sql.prepare("UPDATE teams SET created_at=? WHERE id=?").run(joined, team);
    sql.prepare("UPDATE team_members SET created_at=? WHERE team_id=?").run(joined, team);
    sql.prepare("UPDATE models SET created_at=? WHERE id=?").run(created, model);
    sql.prepare("UPDATE team_shares SET created_at=? WHERE model_id=?").run(created, model);
    sql.prepare("INSERT INTO organization_co_owners(team_id,user_id,granted_at) VALUES(?,?,?)")
      .run(team, guest.id, "2026-12-01T00:00:00.000Z");
    if (enrolled) sql.prepare("INSERT INTO organization_owner_recovery_access(team_id) VALUES(?)").run(team);
  } finally { sql.close(); }
  return { ...studio, model };
}

test("an enrolled company owner can recover with a fresh policy and personal approval across Share and MCP", async () => {
  const { db, owner, designer, guest, team, run, apply, model, script } = await legacyStudio(true);
  const client = await connect(await signInAssistant(guest.cookie), () => "accept");
  const other = await connect(await signInAssistant(owner.cookie), () => "accept");
  const staff = await connect(await signInAssistant(designer.cookie), () => "accept");
  const read = async () => {
    const result = await run(client, "new", { action: "status" });
    return (result.modelAccess as { organizations: { id: string; settingsVersion: string }[] }).organizations.find(g => g.id === team)!;
  };
  const share = "/models/" + model + "/share";
  const html = (cookie: string) => fetch(base + share, { headers: { cookie } }).then(r => r.text());
  try {
    const group = await read();
    expect(group).toMatchObject({ role: "owner", primaryOwnerId: owner.id, ownerRecovery: false, ownerRecoveryAvailable: true });
    expect(await call(client, "bim_check_output", { script })).toMatchObject({
      ownerSettings: { args: { model_id: "new" } }, recoverCompany: { args: { values: { action: "recoverCompany" } } },
    });
    const request = { action: "requestRecovery", ownerId: designer.id, organization: team, reason: "Design agreement on file." };
    const saved = await apply(client, await run(client, model, request));
    const { requestId } = saved.modelAccess as { requestId: string };
    const settings = { action: "ownerSettings", primaryOwnerId: guest.id, organization: team,
      previousVersion: group.settingsVersion, ownerRecovery: true };
    const direct = { ...request, action: "recoverCompany", previousRequest: requestId, settingsVersion: group.settingsVersion };
    expect(await run(client, model, direct)).toMatchObject({ status: "refused" });
    expect(await run(staff, "new", settings)).toMatchObject({ status: "refused" });
    expect(await run(client, "new", { ...settings, primaryOwnerId: designer.id })).toMatchObject({ status: "refused" });
    expect(await apply(client, await run(client, "new", settings))).toMatchObject({ status: "saved" });
    const latest = await read();
    expect(latest).toMatchObject({ primaryOwnerId: guest.id, ownerRecovery: true });
    expect(latest.settingsVersion).not.toBe(group.settingsVersion);
    expect(await run(client, "new", settings)).toMatchObject({ status: "refused" });
    expect(await run(client, model, direct)).toMatchObject({ status: "refused" });
    const move = { ...direct, settingsVersion: latest.settingsVersion };
    expect(await run(other, model, move)).toMatchObject({ status: "refused" });
    expect(await run(staff, model, move)).toMatchObject({ status: "refused" });
    expect(await run(client, model, { ...move, previousRequest: randomUUID() })).toMatchObject({ status: "refused" });
    const preview = await run(client, model, move);
    expect(await html(guest.cookie)).toContain("Recover for Studio");
    expect(await html(owner.cookie)).not.toContain("Recover for Studio");
    expect(await html(designer.cookie)).not.toContain("Recover for Studio");
    const form = { ...settings, previousVersion: latest.settingsVersion, ownerRecovery: "false" };
    expect((await post("/organizations", form, owner.cookie)).status).toBe(303);
    expect(await apply(client, preview)).toMatchObject({ status: "refused" });
    expect((await db.accessTo(designer.id, model))?.access).toBe("owner");
    expect((await post("/organizations", { ...form, previousVersion: (await read()).settingsVersion, ownerRecovery: "true" }, guest.cookie)).status).toBe(303);
    const current = { ...move, settingsVersion: (await read()).settingsVersion };
    const confirmed = await run(client, model, current);
    expect(await apply(client, confirmed)).toMatchObject({ status: "saved", modelAccess: { direct: true, state: "recovered" } });
    expect(await apply(client, confirmed)).toMatchObject({ status: "refused" });
    expect(await run(other, model)).toMatchObject({ modelAccess: {
      ownership: "company", owningOrganization: team, creatorId: designer.id, canManage: true,
      recoveries: [{ state: "recovered", direct: true, requestedBy: guest.id, decidedBy: null }],
    } });
    expect(await html(guest.cookie)).toContain("Recovered directly by");
    expect((await db.accessTo(designer.id, model))?.access).toBe("edit");
  } finally {
    await Promise.all([client.close(), staff.close(), other.close()]);
  }
}, 120_000);

test("legacy recovery requires a different owner and a fresh request across browser and hosted MCP", async () => {
  const { db, owner, designer, guest, team, run, apply, script, model } = await legacyStudio();
  const review = { action: "recoveryStatus" };
  const request = { action: "requestRecovery", organization: team, ownerId: designer.id, reason: "Studio contract <A123>." };
  const status = (cookie: string, url: string) => fetch(base + url, { headers: { cookie } }).then(r => r.text());
  const share = "/models/" + model + "/share";
  const route = "/models/" + model + "/company-access";
  const requester = await connect(await signInAssistant(guest.cookie), () => "accept");
  const reviewer = await connect(await signInAssistant(owner.cookie), () => "accept");
  try {
    expect(await call(requester, "bim_check_output", { script })).toMatchObject({
      status: "ok", requestRecovery: { args: { values: { action: "requestRecovery" } } },
    });
    expect(await run(requester, "new", { action: "status" })).toMatchObject({
      modelAccess: { recoveries: [{ modelId: model, canRequest: true }], moreRecoveries: false },
    });
    expect(await run(requester, model, review)).toMatchObject({
      status: "reported", modelAccess: { recoveries: [{ state: "eligible", ownerId: designer.id }] },
    });
    expect(await status(guest.cookie, "/organizations")).toContain("Start recovery");
    expect(await status(designer.cookie, share)).not.toContain("Request recovery");
    expect(await run(requester, model, { ...request, ownerId: owner.id })).toMatchObject({ status: "refused" });
    const pending = await apply(requester, await run(requester, model, request));
    expect(pending).toMatchObject({ status: "saved", modelAccess: { state: "pending" } });
    const { requestId } = pending.modelAccess as { requestId: string };
    expect(await status(owner.cookie, "/models")).toContain("Review recovery");
    expect(await status(owner.cookie, share)).toContain("Studio contract &lt;A123&gt;.");
    const approve = { action: "decideRecovery", organization: team, requestId, decision: "approve" };
    expect(await run(requester, model, approve)).toMatchObject({ status: "refused" });
    const previous = await run(reviewer, model, approve);
    expect((await post(route, { ...approve, decision: "cancel" }, guest.cookie)).status).toBe(303);
    expect((await post(route, request, guest.cookie)).status).toBe(409);
    expect((await post(route, { ...request, previousRequest: requestId }, guest.cookie)).status).toBe(303);
    expect(await apply(reviewer, previous)).toMatchObject({ status: "refused" });
    expect((await post(route, approve, owner.cookie)).status).toBe(409);
    expect((await db.accessTo(designer.id, model))?.access).toBe("owner");
    const [current] = await db.companyModels.recoveries(owner.id, model);
    expect(current).toMatchObject({ state: "pending", canDecide: true, requestedBy: guest.id });
    const fresh = await run(reviewer, model, { ...approve, requestId: current!.requestId });
    expect(await apply(reviewer, fresh)).toMatchObject({ status: "saved", modelAccess: { state: "recovered" } });
    expect(await apply(reviewer, fresh)).toMatchObject({ status: "refused" });
    expect(await run(requester, model)).toMatchObject({ modelAccess: {
      ownership: "company", owningOrganization: team, creatorId: designer.id, canManage: true,
      recoveries: [{ state: "recovered", requestedBy: guest.id, decidedBy: owner.id, canRequest: false }],
    } });
    expect(await status(guest.cookie, share)).toContain("Company owned");
    expect((await db.accessTo(designer.id, model))?.access).toBe("edit");
  } finally {
    await requester.close();
    await reviewer.close();
  }
}, 120_000);

test("hosted company creation defaults to the member's only company and checks partner access on every approval", async () => {
  const { db, owner, designer, guest, team, company, run, apply, script } = await companyFixture();
  const partner = await company("Engineering", guest);
  const prompts: string[] = [];
  const member = await connect(await signInAssistant(designer.cookie), () => "accept");
  const director = await connect(await signInAssistant(owner.cookie), message => { prompts.push(message); return "accept"; });
  const create = { action: "create", requestId: randomUUID(), name: "Studio project", start: "blank" };
  const share = { action: "companyShare", organization: partner, previous: "none", grant: "view" };
  try {
    expect(await call(member, "bim_script_reference", { topic: "companyStatus" })).toMatchObject({
      script, companyShare: { args: { values: { action: "companyShare" } } },
    });
    expect(await call(member, "bim_check_output", { script })).toMatchObject({ status: "ok" });
    expect(await run(member, "new", { action: "status" })).toMatchObject({
      modelAccess: { defaultOwner: { ownership: "company", organization: team, grant: "edit" } },
    });
    expect(await run(director, "new", { action: "status" })).toMatchObject({ modelAccess: { defaultOwner: { ownership: "choose" } } });
    expect(await run(director, "new", create)).toMatchObject({ status: "refused" });
    const preview = await run(member, "new", create);
    expect(preview).toMatchObject({ modelAccess: { ownership: "company", organization: team, company: "Studio", grant: "edit" } });
    expect(await db.countModelsOf(owner.id)).toBe(0);
    const saved = await apply(member, preview);
    expect(saved).toMatchObject({ status: "saved", modelAccess: { ready: true, ownership: "company" } });
    const { modelId } = saved.modelAccess as { modelId: string };
    expect(await run(member, "new", create)).toMatchObject({ status: "reported", modelAccess: { modelId } });
    expect(await db.countModelsOf(owner.id)).toBe(1);
    expect(await db.countModelsOf(designer.id)).toBe(0);
    expect(await run(member, modelId)).toMatchObject({ status: "reported", modelAccess: {
      ownership: "company", owningOrganization: team, access: "edit", canManage: false, shares: [],
    } });
    expect(await run(member, modelId, share)).toMatchObject({ status: "refused" });
    expect(await run(director, modelId)).toMatchObject({ modelAccess: { owner: "Studio", canManage: true } });
    expect(await run(director, modelId, { ...share, organization: team, previous: "edit", grant: "none" }))
      .toMatchObject({ status: "refused" });
    const grant = await run(director, modelId, share);
    expect(await db.accessTo(guest.id, modelId)).toBeFalsy();
    expect(await apply(director, grant)).toMatchObject({ status: "saved", modelAccess: { company: "Engineering", grant: "view" } });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("view");
    const revoke = await run(director, modelId, { ...share, previous: "view", grant: "none" });
    expect(await apply(director, revoke)).toMatchObject({ status: "saved" });
    expect(await db.accessTo(guest.id, modelId)).toBeFalsy();
    expect(await apply(director, grant)).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(2);
  } finally {
    await member.close();
    await director.close();
  }
}, 120_000);

test("an outside administrator identifies a partner without granting access and the owning company approves separately", async () => {
  const { db, owner, guest, run, apply } = await companyFixture();
  const organization = randomUUID();
  expect(await db.organizations.change(guest.id, { action: "create", team: organization, name: "Consultants" })).toBe(true);
  const director = await connect(await signInAssistant(owner.cookie), () => "accept");
  const partner = await connect(await signInAssistant(guest.cookie), () => "accept");
  try {
    const created = await apply(director, await run(director, "new", {
      action: "create", requestId: randomUUID(), name: "Clinic", start: "blank",
    }));
    const { modelId } = created.modelAccess as { modelId: string };
    expect(await db.share({ modelId, userId: guest.id, role: "view", invitedBy: owner.id })).toBeTruthy();
    const grant = { action: "companyShare", organization, previous: "none", grant: "edit" };
    expect(await run(director, modelId, grant)).toMatchObject({ status: "refused" });
    const initial = await run(partner, modelId);
    expect(initial).toMatchObject({ modelAccess: { canManage: false, shares: [], organizations: [
      { id: organization, canOffer: true, offered: false },
    ] } });
    const { directGrantId: grantId } = initial.modelAccess as { directGrantId: string };
    const offer = { action: "offerCompany", organization, grantId, active: true };
    expect(await apply(partner, await run(partner, modelId, offer))).toMatchObject({ status: "saved" });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("view");
    const first = await run(director, modelId, grant);
    expect(first).toMatchObject({ modelAccess: { offeredBy: guest.email, company: "Consultants" } });
    const withdraw = { ...offer, active: false };
    expect(await apply(partner, await run(partner, modelId, withdraw))).toMatchObject({ status: "saved" });
    expect(await apply(director, first)).toMatchObject({ status: "refused" });
    expect(await apply(partner, await run(partner, modelId, offer))).toMatchObject({ status: "saved" });
    expect(await apply(director, await run(director, modelId, grant))).toMatchObject({ status: "saved" });
    expect(await apply(partner, await run(partner, modelId, withdraw))).toMatchObject({ status: "saved" });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("edit");
    expect(await apply(director, await run(director, modelId, { ...grant, previous: "edit", grant: "none" }))).toMatchObject({ status: "saved" });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("view");
  } finally {
    await director.close();
    await partner.close();
  }
}, 120_000);

test("hosted company creation cannot fall back to a standing personal grant when membership ends", async () => {
  const { db, team, designer, owner, run, apply } = await companyFixture();
  const token = await signInAssistant(designer.cookie);
  const [grant] = await db.assistantGrantsOf(designer.id);
  if (!grant) throw new Error("Missing connection");
  const permission = await post("/connect/assistants/" + grant.id + "/permissions",
    { previous: "initial", allow: "create" }, designer.cookie);
  expect(permission.status).toBe(303);
  const member = await connect(token, () => "accept");
  const create = { action: "create", requestId: randomUUID(), name: "Draft", start: "blank" };
  try {
    const privatePreview = await run(member, "new", { ...create, ownership: "personal", requestId: randomUUID() });
    expect(privatePreview).toMatchObject({ standingApproval: true, modelAccess: { ownership: "personal" } });
    const preview = await run(member, "new", create);
    expect(preview).toMatchObject({ modelAccess: { ownership: "company", organization: team } });
    const { members } = await db.organizations.read(owner.id, undefined, true);
    expect(await db.organizations.change(owner.id, { action: "remove", team, person: designer.id,
      since: members.find(m => m.id === designer.id)!.since })).toBe(true);
    expect(await apply(member, preview)).toMatchObject({ status: "refused" });
    expect(await db.countModelsOf(owner.id)).toBe(0);
    expect(await db.countModelsOf(designer.id)).toBe(0);
    expect(await run(member, "new", { action: "status" })).toMatchObject({ modelAccess: { defaultOwner: { ownership: "personal" } } });
  } finally { await member.close(); }
}, 120_000);

test("hosted adoption is voluntary and a demoted company admin cannot approve a direct share change", async () => {
  const { db, owner, designer, guest, team, role, run, apply } = await companyFixture();
  let demote = false;
  const member = await connect(await signInAssistant(designer.cookie), async () => {
    if (demote) expect(await role("member:admin", "manager")).toBe(true);
    return "accept" as const;
  });
  const director = await connect(await signInAssistant(owner.cookie), () => "accept");
  const create = { action: "create", requestId: randomUUID(), name: "Personal project", start: "blank", organization: team, grant: "edit" };
  const adopt = { action: "adoptCompany", organization: team };
  try {
    // Existing integrations that pass a share pair must still create a personal model.
    const saved = await apply(member, await run(member, "new", create));
    expect(saved).toMatchObject({ status: "saved", modelAccess: { ownership: "personal" } });
    const { modelId } = saved.modelAccess as { modelId: string };
    expect(await run(member, modelId)).toMatchObject({ modelAccess: { ownership: "personal", canManage: true,
      organizations: [{ id: team, eligibleForAdoption: true }] } });
    expect(await run(director, modelId, adopt)).toMatchObject({ status: "refused" });
    const move = await run(member, modelId, adopt);
    expect(await db.companyModels.read(owner.id, modelId)).toBeNull();
    expect(await apply(member, move)).toMatchObject({ status: "saved", modelAccess: { modelId, ownership: "company" } });
    expect(await run(member, modelId, adopt)).toMatchObject({ status: "refused" });
    expect(await run(member, modelId)).toMatchObject({ modelAccess: { canManage: false, access: "edit" } });
    await shareByInvitation(base, dataDir, { owner: owner.cookie, recipient: guest.cookie, modelId, email: guest.email, role: "view" });
    const status = await run(director, modelId);
    expect(status).toMatchObject({ modelAccess: { shares: [{ recipientId: guest.id, grant: "view", canChange: true }] } });
    const { grantId } = (status.modelAccess as { shares: { grantId: string }[] }).shares[0]!;
    const edit = { action: "personalShare", grantId, recipientId: guest.id, previous: "view", grant: "edit" };
    expect(await role("member:", "admin")).toBe(true);
    expect(await run(member, modelId)).toMatchObject({ modelAccess: { canManage: true } });
    const stale = await run(member, modelId, edit);
    demote = true;
    expect(await apply(member, stale)).toMatchObject({ status: "refused" });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("view");
    expect(await run(member, modelId)).toMatchObject({ modelAccess: { canManage: false, shares: [] } });
    expect(await run(member, modelId, edit)).toMatchObject({ status: "refused" });
    expect(await apply(director, await run(director, modelId, edit))).toMatchObject({ status: "saved" });
    expect((await db.accessTo(guest.id, modelId))?.access).toBe("edit");
    const revoke = await run(director, modelId, { ...edit, previous: "edit", grant: "none" });
    expect(await apply(director, revoke)).toMatchObject({ status: "saved" });
    expect(await db.accessTo(guest.id, modelId)).toBeFalsy();
    expect(await run(director, modelId)).toMatchObject({ modelAccess: { shares: [] } });
  } finally {
    await member.close();
    await director.close();
  }
}, 120_000);

test("hosted model slots follow current membership across My models, import and private script creation", async () => {
  const team = randomUUID();
  const { unlimitedModelOrganizations } = readConfig({ MUTINYBIM_WEB_UNLIMITED_MODEL_ORGANIZATIONS: ` ${team}, ` });
  await app?.close();
  await start(1_500, undefined, { modelLimit: 1, unlimitedModelOrganizations });
  if (!app) throw new Error("Missing host");
  const db = app.db;
  const email = "member@example.test";
  const cookie = await signUp(email, "Member");
  await signUp("team@example.test", "Office");
  confirmAddress(dataDir, email);
  confirmAddress(dataDir, "team@example.test");
  const owner = (await db.userByEmail("team@example.test"))!;
  const member = (await db.userByEmail(email))!;
  const org = db.organizations;
  const invite = randomUUID();
  expect(await org.change(owner.id, { action: "create", team, name: "Design office" })).toBe(true);
  expect(await org.change(owner.id, { action: "invite", team, invitations: [{ id: invite, email }] })).toBe(true);
  await makeModel(cookie, "Original");
  const page = async (path: string) => (await fetch(base + path, { headers: { cookie } })).text();
  const client = await connect(await signInAssistant(cookie), async () => "accept" as const);
  const script = { key: "host.model-access", version: "1" };
  const run = (values: Body = { action: "status" }) => call(client, "bim_run_script", { script, model_id: "new", values });
  const preview = () => run({ action: "create", ownership: "personal", requestId: randomUUID(), name: "Library", start: "blank" });
  const apply = (result: Body) => call(client, "bim_apply_output", (result.apply_with as { args: Body }).args);
  try {
    expect(await call(client, "bim_script_reference", { search: "model slots" })).toMatchObject({
      script, instructions: expect.stringContaining("modelAccess.modelLimit"),
    });
    expect(await run()).toMatchObject({ modelAccess: { modelLimit: 1, organizations: [] } });
    expect(await page("/models/import")).toContain('data-testid="import-slots-full"');
    expect(await org.change(member.id, { action: "accept", id: invite })).toBe(true);
    expect(await run()).toMatchObject({ modelAccess: { modelLimit: null, organizations: [{ id: team, role: "member" }] } });
    expect(await page("/models")).toContain("model · unlimited");
    expect(await page("/models/import")).toContain('data-testid="import-package-form"');
    expect(await apply(await preview())).toMatchObject({ status: "saved", modelAccess: { ready: true } });

    expect(await page("/models")).toContain("models · unlimited");

    const pending = await preview();
    const seat = (await org.read(owner.id, undefined, true)).members.find(m => m.id === member.id)!;
    expect(await org.change(owner.id, { action: "remove", team, person: member.id, since: seat.since })).toBe(true);
    expect(await run()).toMatchObject({ modelAccess: { modelLimit: 1, organizations: [] } });
    expect(await apply(pending)).toMatchObject({ status: "refused" });
    for (const path of ["/models", "/models/import"]) {
      const over = await page(path);
      expect(over).toContain("You use 2 model slots. Your limit is 1. Existing models stay available.");
      expect(over).toContain("Free 2 slots to add another.");
    }
    expect((await post("/models", { name: "Late", start: "blank" }, cookie)).status).toBe(409);
    expect(await db.countModelsOf(member.id)).toBe(2);
  } finally {
    await client.close();
  }
}, 120_000);

test("hosted model access starts with an empty account, requires approval and never restores a revoked grant", async () => {
  if (!app) throw new Error("Missing host");
  const db = app.db;
  const email = "designer@example.test";
  const cookie = await signUp(email, "Designer");
  confirmAddress(dataDir, email);
  const owner = await db.userByEmail(email);
  if (!owner) throw new Error("Missing owner");
  const organization = "552c848a-d65e-4412-8a21-4b5c8752ad15";
  const company = "Example office";
  expect(await db.organizations.change(owner.id, { action: "create", team: organization, name: company })).toBe(true);
  const token = await signInAssistant(cookie);
  let client = await connect(token);
  const script = { key: "host.model-access", version: "1" };
  const run = (model_id: string, values: Body = { action: "status" }) =>
    call(client, "bim_run_script", { script, model_id, values });
  const args = (result: Body) => (result.apply_with as { args: Body }).args;
  const apply = (result: Body) => call(client, "bim_apply_output", args(result));
  const create = { action: "create", ownership: "personal", requestId: "54f05d86-130a-4a87-aaf5-533cf215573a", name: "Synthetic building", start: "blank" };
  const prompts: string[] = [];
  try {
    expect(await call(client, "bim_script_reference", { search: "model-access" })).toMatchObject({ script });
    expect(await call(client, "bim_check_output", { script })).toMatchObject({ status: "ok" });
    expect(await run("new")).toMatchObject({ status: "reported", modelAccess: { organizations: [
      { id: organization, name: company, role: "owner", grant: "none" },
    ] } });
    const preview = await run("new", create);
    expect(preview).toMatchObject({ status: "previewed", modelAccess: { ready: false, grant: "none" } });
    expect(await call(client, "bim_apply_output", { ...args(preview), values: { ...create, grant: "edit", organization } }))
      .toMatchObject({ status: "refused" });
    expect(await apply(preview)).toMatchObject({ message: expect.stringContaining("/approvals/") });
    expect(await db.modelsOf(owner.id)).toHaveLength(0);
    const approval = await waitingApproval(cookie);
    const page = await fetch(base + "/approvals/" + approval, { headers: { cookie } });
    expect(await page.text()).toContain(create.name);
    await post("/approvals/" + approval, { decision: "approve" }, cookie);
    await client.close();
    client = await connect(token, message => { prompts.push(message); return "accept"; });
    const created = await apply(preview);
    expect(created).toMatchObject({ status: "saved", modelAccess: { ready: true, name: create.name } });
    const { modelId } = created.modelAccess as { modelId: string };
    expect(await run("new", create)).toMatchObject({ status: "reported", modelAccess: { modelId } });
    expect(await db.modelsOf(owner.id)).toHaveLength(1);
    expect(prompts).toHaveLength(0);
    const share = { action: "share", organization, previous: "none", grant: "view" };
    const view = await run(modelId, share);
    expect(view).toMatchObject({ status: "previewed", modelAccess: { company, grant: "view" } });
    const second = await connect(await signInAssistant(cookie), () => "accept");
    try {
      expect(await call(second, "bim_apply_output", args(view))).toMatchObject({ status: "refused" });
    } finally { await second.close(); }
    expect(await apply(view)).toMatchObject({ status: "saved", modelAccess: { canRepresent: true } });
    expect(prompts[0]).toContain(company);
    expect(prompts[0]).toContain("view");
    expect(await run(modelId, share)).toMatchObject({ status: "refused" });
    const edit = await run(modelId, { ...share, previous: "view", grant: "edit" });
    expect(await apply(edit)).toMatchObject({ status: "saved", modelAccess: { grant: "edit" } });
    const remove = await run(modelId, { ...share, previous: "edit", grant: "none" });
    expect(await apply(remove)).toMatchObject({ status: "saved", modelAccess: { grant: "none" } });
    expect(await apply(view)).toMatchObject({ status: "refused" });
    expect(await run(modelId)).toMatchObject({ modelAccess: { organizations: [{ grant: "none", canRepresent: false }] } });
    expect(prompts).toHaveLength(3);
    const stale = await run(modelId, share);
    await client.close();
    client = await connect(token, async () => {
      await db.organizations.change(owner.id, { action: "share", model: modelId, team: organization, previous: null, grant: "edit" });
      return "accept" as const;
    });
    expect(await apply(stale)).toMatchObject({ status: "refused" });
    expect(await run(modelId)).toMatchObject({ modelAccess: { organizations: [{ grant: "edit" }] } });
  } finally {
    await client.close();
  }
}, 120_000);

test("a shared editor can carry decisions through a retained snapshot only while the original link holds", async () => {
  if (!app) throw Error("Missing host");
  const email = "designer@example.test";
  const owner = await signUp("studio@example.test", "Studio");
  const recipient = await signUp(email, "Designer");
  const source = await makeModel(owner, "Survey");
  const model_id = await makeModel(owner, "Design");
  for (const modelId of [source, model_id]) {
    await shareByInvitation(base, dataDir, { owner, recipient, modelId, email, role: "edit" });
  }
  const [share] = await app.db.sharesOf(source);
  if (!share) throw Error("Missing share");
  const token = await signInAssistant(recipient);
  let revoke = false;
  const approve = async () => {
    if (revoke) expect((await post("/models/" + source + "/share/" + share.user_id + "/delete", {}, owner)).status).toBe(200);
    return "accept" as const;
  };
  let client = await connect(token, approve);
  const script = { key: "host.reconciliation", version: "1" };
  const values = { source, revision: 0, destination: 0, name: "Review datum", "keep.level-1": true };
  const preview = (extra: Body = {}) => call(client, "bim_run_script", { model_id, script, values: { ...values, ...extra } });
  const apply = (result: Body) => call(client, "bim_apply_output", (result.apply_with as { args: Body }).args);
  try {
    const host = await app.models.host(model_id);
    expect(await preview()).toMatchObject({ status: "reported", reconciliation: { handoff: { action: "requestPermission" } } });
    const access = { key: "host.model-access", version: "1" };
    const fork = (values: Body) => call(client, "bim_run_script", { model_id: source, script: access, values });
    const ask = { action: "requestFork", grantId: share.grant_id, revision: 0 };
    expect(await fork({ action: "forkStatus" })).toMatchObject({ modelAccess: {
      requestsAvailable: true, grantId: share.grant_id, forkRequest: null,
    } });
    expect(await fork({ ...ask, revision: 1 })).toMatchObject({ status: "refused" });
    const first = await fork(ask);
    expect(first.status).toBe("previewed");
    const sent = await apply(first);
    expect(sent).toMatchObject({ status: "saved", modelAccess: { state: "pending" } });
    const { requestId } = sent.modelAccess as { requestId: string };
    const answer = { action: "approveForkRequest", requestId, revision: 0 };
    expect(await fork(answer)).toMatchObject({ status: "refused" });
    expect(await fork(ask)).toMatchObject({ status: "refused" });
    const reviewer = await connect(await signInAssistant(owner), () => "accept");
    try {
      const inspect = (values: Body, model_id = source) => call(reviewer, "bim_run_script", { model_id, script: access, values });
      expect(await inspect({ action: "forkRequests" }, "new")).toMatchObject({ status: "reported",
        modelAccess: { requests: [{ direction: "incoming", modelId: source, requestId, revision: 0 }] } });
      expect(await inspect({ action: "forkStatus" })).toMatchObject({ modelAccess: {
        shares: [{ forkRequest: { requestId, state: "pending" } }],
      } });
      const accept = await inspect(answer);
      expect(accept.status).toBe("previewed");
      const save = (result: Body) => call(reviewer, "bim_apply_output", (result.apply_with as { args: Body }).args);
      expect(await apply(await fork({ ...answer, action: "cancelForkRequest" }))).toMatchObject({ status: "saved" });
      expect(await save(accept)).toMatchObject({ status: "refused" });
      expect(await apply(first)).toMatchObject({ status: "refused" });
      const retry = await apply(await fork(ask));
      const latest = (retry.modelAccess as { requestId: string }).requestId;
      expect(await save(await inspect({ ...answer, requestId: latest }))).toMatchObject({
        status: "saved", modelAccess: { state: "approved" },
      });
    } finally { await reviewer.close(); }
    expect(await preview()).toMatchObject({ status: "reported", reconciliation: { canStage: false, handoff: { action: "fork" } } });
    const status = await fork({ action: "forkStatus" });
    const { permissionId } = (status.modelAccess as { permission: { permissionId: string } }).permission;
    const pending = await fork({ action: "fork", permissionId, revision: 0, name: "Survey snapshot", requestId: "172b380c-884d-46cf-a18d-425cc075342c" });
    const saved = await apply(pending);
    expect(saved).toMatchObject({ status: "saved" });
    const snapshot = (saved.modelAccess as { modelId: string }).modelId;
    expect(await preview()).toMatchObject({ status: "reported", reconciliation: { canStage: false, handoff: { action: "useSnapshot", snapshot } } });
    expect(await preview({ snapshot, revision: 1 })).toMatchObject({ status: "refused" });
    const plan = await preview({ snapshot });
    expect(plan).toMatchObject({ status: "previewed", reconciliation: { canStage: true, snapshot, upstream: { modelId: source, revision: 0 } } });
    expect(await host.registry.list(model_id)).toHaveLength(0);
    await client.close();
    client = await connect(token, approve);
    expect(await apply(plan)).toMatchObject({ status: "saved", source, model_id });
    expect(await apply(plan)).toMatchObject({ status: "refused" });
    const next = await preview({ snapshot, name: "Another review" });
    revoke = true;
    expect(await apply(next)).toMatchObject({ status: "refused" });
    expect(await preview({ snapshot })).toMatchObject({ status: "refused" });
    expect(await host.registry.list(model_id)).toHaveLength(1);
    expect((await app.models.head(model_id)).revision).toBe(0);
  } finally { await client.close(); }
}, 90_000);

test("headless reconciliation pins both models and stages only an approved destination branch", async () => {
  if (!app) throw Error("Missing host");
  const owner = await signUp("review@example.test", "Reviewer");
  const editor = await signUp("writer@example.test", "Writer");
  const source = await makeModel(owner, "Reference");
  const model_id = await makeModel(owner, "Destination");
  const script = { key: "host.reconciliation", version: "1" };
  const token = await signInAssistant(owner);
  const prompts: string[] = [];
  const approve = (message: string) => { prompts.push(message); return "accept" as const; };
  let client = await connect(token, approve);
  const other = await connect(await signInAssistant(editor), async message => {
    await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId: model_id, email: "writer@example.test", role: "view" });
    return approve(message);
  });
  const host = await app.models.host(model_id);
  const list = () => host.registry.list(model_id);
  const values = { source, revision: 0, destination: 0, name: "Review datum", "keep.level-1": true };
  const preview = (who: Client, request: Body) => call(who, "bim_run_script", { model_id, script, values: request });
  try {
    expect(await call(client, "bim_check_output", { script })).toMatchObject({ status: "ok" });
    expect(await preview(other, values)).toMatchObject({ status: "refused" });
    for (const modelId of [source, model_id]) {
      await shareByInvitation(base, dataDir, { owner, recipient: editor, modelId, email: "writer@example.test", role: "edit" });
    }
    const shared = await preview(other, values);
    expect(shared).toMatchObject({ status: "reported", nothing_changed: true, message: expect.stringContaining("comparison only"),
      reconciliation: { canStage: false, revision: 0, destination: 0, changes: { edits: 1 }, rows: [{ target: "level-1" }] } });
    expect(shared).not.toHaveProperty("apply_with");
    expect(shared.reconciliation).not.toHaveProperty("records");
    expect(await preview(other, { source })).toMatchObject({ status: "reported", reconciliation: { canStage: false } });
    expect(prompts).toHaveLength(0);
    expect(await list()).toHaveLength(0);
    const review = await preview(client, { source });
    expect(review).toMatchObject({ status: "reported", nothing_changed: true,
      reconciliation: { revision: 0, destination: 0, rows: [{ id: "level-1", target: "level-1" }] } });
    expect(review).not.toHaveProperty("apply_with");
    expect(review.reconciliation).not.toHaveProperty("records");
    for (const change of [{ destination: 1 }, { revision: 1 }, { "adopt.level-1": true }, { source: model_id }]) {
      expect(await preview(client, { ...values, ...change })).toMatchObject({ status: "refused" });
    }
    const result = await preview(client, values);
    expect(result).toMatchObject({ status: "previewed", nothing_changed: true, reconciliation: { canStage: true, changes: { edits: 1 } } });
    const args = (result.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", { ...args, values: { ...values, name: "Other" } })).toMatchObject({ status: "refused" });
    expect(await call(other, "bim_apply_output", args)).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(0);
    expect(await list()).toHaveLength(0);
    await client.close();
    client = await connect(token, approve);
    const saved = await call(client, "bim_apply_output", args);
    expect(saved).toMatchObject({ status: "saved", model_id, source, branch: expect.any(String) });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Review datum");
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "refused" });
    const branches = await list();
    expect(branches).toHaveLength(1);
    expect(branches[0]).toMatchObject({ baseModelId: model_id, baseRevision: 0, branchId: saved.branch });
    const branch = await app.models.headFor(model_id, branches[0]!.modelId);
    expect(branch?.elements["level-1"]).toMatchObject({ reconciliation: [{ object: "level-1", revision: 0 }] });
    for (const id of [source, model_id]) expect((await app.models.head(id)).revision).toBe(0);

    // The editor owns this source. Destination permission changes inside the approval prompt.
    const own = await makeModel(editor, "Writer's reference");
    const pending = await preview(other, { ...values, source: own, name: "Downgraded during review" });
    expect(pending).toMatchObject({ status: "previewed" });
    expect(await call(other, "bim_apply_output", (pending.apply_with as { args: Body }).args)).toMatchObject({ status: "refused" });
    expect(prompts).toHaveLength(2);
    expect(await list()).toHaveLength(1);

    // A separate source edit creates a second revision to select from. Only the adopted record lands.
    const change = await call(client, "bim_run_script", { model_id: source, branch: "main",
      script: { source: LEVEL_SCRIPT("roof", "Roof", 7200), reads: { levels: true } } });
    expect(change).toMatchObject({ status: "previewed" });
    expect(await call(client, "bim_apply_output", (change.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
    const tracking = await preview(client, { source, revision: 0, destination: 0, markReviewed: true });
    expect(tracking).toMatchObject({ status: "previewed", nothing_changed: true });
    expect(await preview(client, { updates: true })).toMatchObject({ updates: { sources: [] } });
    const markerArgs = (tracking.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", markerArgs)).toMatchObject({ status: "saved", reviewed: 0, models_unchanged: true });
    expect(await call(client, "bim_apply_output", markerArgs)).toMatchObject({ status: "refused" });
    expect(await preview(client, { updates: true })).toMatchObject({ updates: { sources: [
      { id: source, sync: { reviewed: { revision: 0, destinationRevision: 0 }, accepted: null, head: 1, upstreamRevisions: 1, localRevisions: 0 } },
    ] } });
    expect(await preview(client, { ...values, markReviewed: true })).toMatchObject({ status: "refused" });
    expect(await list()).toHaveLength(1);
    const filtered = await preview(client, { source, revision: 1, destination: 0, query: "ROOF", kind: "level" });
    expect(filtered).toMatchObject({ status: "reported", reconciliation: { total: 2, filteredTotal: 1,
      counts: { byKind: { level: 2 } }, filteredCounts: { byKind: { level: 1 } }, rows: [{ id: "roof" }] } });
    expect(filtered.reconciliation).not.toHaveProperty("next_offset");
    expect(filtered.reconciliation).toMatchObject({ branchScope: { kind: "mapped", objects: 0 }, branchCheck: "no mapped changes" });
    const next = await preview(client, { source, revision: 1, destination: 0, name: "Roof review",
      "defer.level-1": true, "adopt.roof": false, limit: 1 });
    expect(next).toMatchObject({ status: "previewed", reconciliation: { next_offset: 1,
      rows: [{ id: "level-1" }], counts: { byAction: { adopt: 1, defer: 1 } }, changes: { creates: 1, edits: 0 },
      branchScope: { kind: "adopted", objects: 1, maxBranches: 12, sampleLimit: 20 },
      branchCheck: "checked", branchImpacts: [{ branchId: saved.branch, revision: 1, total: 0 }] } });
    const staged = await call(client, "bim_apply_output", (next.apply_with as { args: Body }).args);
    expect(staged).toMatchObject({ status: "saved", revision: 1 });
    const newer = (await list()).find(b => b.branchId === staged.branch);
    expect(newer).toBeDefined();
    const proposal = await app.models.headFor(model_id, newer!.modelId);
    expect(Object.values(proposal!.elements)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Roof", reconciliation: [expect.objectContaining({ object: "roof", revision: 1 })] }),
    ]));
    expect(proposal?.elements["level-1"]).not.toHaveProperty("reconciliation");
    expect((await app.models.head(model_id)).revision).toBe(0);
    expect((await app.models.head(source)).revision).toBe(1);
  } finally {
    await client.close();
    await other.close();
  }
}, 180_000);

test("headless reconciliation unlink and resume each require a fresh personal preview", async () => {
  const owner = await signUp("tracking@example.test", "Reviewer");
  const source = await makeModel(owner, "Reference");
  const model_id = await makeModel(owner, "Destination");
  const client = await connect(await signInAssistant(owner), () => "accept");
  const script = { key: "host.reconciliation", version: "1" };
  const preview = (who: Client, request: Body) => call(who, "bim_run_script", { model_id, script, values: request });
  try {
    const marker = await preview(client, { source, revision: 0, destination: 0, markReviewed: true });
    expect(await call(client, "bim_apply_output", (marker.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });
    const unlink = await preview(client, { source, destination: 0, unlink: true });
    expect(unlink).toMatchObject({ status: "previewed", nothing_changed: true });
    expect(await preview(client, { updates: true })).toMatchObject({ updates: { sources: [{ id: source }] } });
    const stopArgs = (unlink.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", stopArgs)).toMatchObject({ status: "saved", unlinked: true, models_unchanged: true });
    expect(await call(client, "bim_apply_output", stopArgs)).toMatchObject({ status: "refused" });
    expect(await preview(client, { updates: true })).toMatchObject({ updates: { sources: [] } });
    const resume = await preview(client, { source, revision: 0, destination: 0, markReviewed: true });
    expect(await call(client, "bim_apply_output", (resume.apply_with as { args: Body }).args)).toMatchObject({ status: "saved", reviewed: 0 });
    expect(await preview(client, { updates: true })).toMatchObject({ updates: { sources: [{ id: source, sync: { tracking: "tracking" } }] } });
  } finally { await client.close(); }
}, 60_000);
