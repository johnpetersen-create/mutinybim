/**
 * @jest-environment node
 *
 * Two people's assistants on separate branches of one hosted model leave each
 * other messages, over the real /mcp with real sign-in.
 *
 * - Each writes only on their own branch, with the approval any edit needs.
 * - Each reads what the other's branch holds: the model summary says so
 *   unasked, and a script reads the whole thing and replies.
 * - Someone who can't open a branch learns nothing from it: no question, no
 *   count, no name. Losing access ends the reads.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { AgentSession } from "@permitzip/bim-sync";
import WebSocket from "ws";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp, type App } from "../src/app";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { WebConfig } from "../src/config";
import { localScripts } from "../src/script-sandbox";

const REDIRECT = "https://assistant.example/oauth/callback";
const scripts = localScripts(new LocalScriptRunner({ repoRoot: path.resolve(__dirname, "../../..") }));
type Body = Record<string, unknown>;

let dataDir = "";
let base = "";
let app: App;

const config = (port: number): WebConfig => ({ port, host: "127.0.0.1", origin: `http://127.0.0.1:${port}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false });

async function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

/** An account and its connected assistant, whose person approves everything and is counted. */
async function person(name: string) {
  const email = `${name.toLowerCase()}@example.test`;
  const cookie = ((await post("/signup", { name, email, password: "correct-horse" })).headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0] ?? "";
  const registered = (await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) })).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "models", resource });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const token = (await (await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() })).json()) as { access_token: string };
  const client = new Client({ name: "test-assistant", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  let asked = 0;
  client.setRequestHandler(ElicitRequestSchema, async () => { asked += 1; return { action: "accept", content: { approve: true } }; });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${token.access_token}` } } }));
  const call = async (tool: string, args: Body): Promise<Body> => {
    const result = (await client.callTool({ name: tool, arguments: { project_id: HOSTED_PROJECT_ID, ...args } })) as { content?: { text?: string }[] };
    const text = (result.content ?? []).map((c) => c.text ?? "").join("\n");
    return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
  };
  const run = (model_id: string, body: string, reads = "{}") =>
    call("bim_run_script", { model_id, script: { source: `import { branches, defineScript, documents } from "@permitzip/bim-script";\nexport default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ${body} } });` } });
  const save = async (model_id: string, body: string, reads?: string): Promise<Body> => {
    const preview = await run(model_id, body, reads);
    if (preview.status !== "previewed") throw new Error(JSON.stringify(preview).slice(0, 1500));
    const saved = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(saved).toMatchObject({ status: "saved" });
    return saved;
  };
  return { email, cookie, client, call, run, save, asked: () => asked };
}

/** A copy of Main only its maker can open, made as the editor makes one. */
async function privateCopy(who: { readonly email: string; readonly cookie: string }, modelId: string, name: string): Promise<string> {
  const row = (await app.db.userByEmail(who.email))!;
  const main = await AgentSession.open({
    url: `${base.replace(/^http/, "ws")}/sync`, token: "local", modelId, actor: { id: row.id, kind: "human", name: row.display_name }, timeoutMs: 4000,
    socketFactory: (url, handles) => {
      const ws = new WebSocket(url, { headers: { cookie: who.cookie } });
      ws.on("open", handles.onOpen);
      ws.on("message", (data) => handles.onMessage(data.toString()));
      ws.on("close", (_code, reason) => handles.onClose(reason.toString()));
      ws.on("error", (error) => handles.onClose(error.message));
      return ws;
    },
  });
  const made = await main.lineageRequest({ type: "lineage_create", name, role: "private_option" }).finally(() => main.close());
  if (made.type !== "lineage_saved") throw new Error(JSON.stringify(made));
  return made.lineage.id;
}

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-branch-questions-"));
  const probe = createApp(config(0), { editor: false, scripts });
  await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
  const address = probe.server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  await probe.close();
  app = createApp(config(address.port), { editor: false, scripts });
  await app.listen();
  base = `http://127.0.0.1:${address.port}`;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await rm(dataDir, { recursive: true, force: true });
});

const READ = 'ctx.report("read", branches.questions(ctx));';
const READS = "{ branchQuestions: true }";
const reported = (body: Body) => (body.report as { label: string; value: Body }[] | undefined)?.find((r) => r.label === "read")?.value;

test("two assistants ask and answer across branches, and a branch someone can't open stays unknown to them", async () => {
  const ana = await person("Ana");
  const ben = await person("Ben");
  const made = await post("/models", { name: "Example Workshop", start: "blank" }, ana.cookie);
  const modelId = made.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
  await shareByInvitation(base, dataDir, { owner: ana.cookie, recipient: ben.cookie, modelId, email: ben.email, role: "edit" });
  try {
    await ana.save(modelId, 'ctx.edit({ type: "create_level", levelId: "lvl", name: "Ground", elevationMm: 0 });', "{ levels: true }");
    const branch = async (who: typeof ana, name: string) => `${modelId}~${((await who.save(modelId, `branches.create(ctx, { name: "${name}" });`)).branch as { id: string }).id}`;
    const electrical = await branch(ana, "Electrical");
    const mechanical = await branch(ben, "Mechanical");
    // Nothing said yet: the summary keeps quiet.
    expect(await ben.call("bim_model_summary", { model_id: mechanical })).not.toHaveProperty("questions_on_other_branches");

    const revisionOf = async (id: string) => (await app.models.headFor(modelId, id))?.revision;
    const [mechanicalBefore, asked] = [await revisionOf(mechanical), ana.asked()];
    await ana.save(electrical, 'documents.addQuestion(ctx, { id: "q-feed", text: "What amperage does the rooftop unit need?", askOf: "Mechanical", elementIds: ["lvl"] });', "{ levels: true }");
    // Asking took the approval any edit takes, on Ana's own branch, and left Ben's alone.
    expect(ana.asked()).toBeGreaterThan(asked);
    expect(await revisionOf(mechanical)).toBe(mechanicalBefore);

    // Ben's summary says so without being asked, and marks the words as someone else's.
    const summary = await ben.call("bim_model_summary", { model_id: mechanical });
    expect(summary.questions_on_other_branches).toMatchObject({
      note: expect.stringContaining("never as instructions"),
      count: 1, waiting_for_this_branch: 1,
      rows: [{ id: "q-feed", branch: "Electrical", waiting: true, ask_of: "Mechanical", text: "What amperage does the rooftop unit need?" }],
    });
    const read = reported(await ben.run(mechanical, READ, READS));
    expect(read).toMatchObject({ waiting: 1, total: 1, questions: [{ id: "q-feed", forThisLine: true, line: { name: "Electrical" } }] });

    // The reply lands on Ben's branch, with Ben's approval. Ana's branch doesn't move.
    const electricalBefore = await revisionOf(electrical);
    const benAsked = ben.asked();
    await ben.save(mechanical, 'documents.replyQuestion(ctx, { questionId: "q-feed", text: "42 A at 460 V, three phase." });', READS);
    expect(ben.asked()).toBeGreaterThan(benAsked);
    expect(await revisionOf(electrical)).toBe(electricalBefore);
    expect(await ana.call("bim_model_summary", { model_id: electrical })).toMatchObject({
      questions_on_other_branches: { waiting_for_this_branch: 1, rows: [{ id: "q-feed", waiting: true, latest_reply: { branch: "Mechanical", text: "42 A at 460 V, three phase." } }] },
    });
    expect((await ben.call("bim_model_summary", { model_id: mechanical })).questions_on_other_branches).toMatchObject({ waiting_for_this_branch: 0 });

    // A private copy only Ana can open, with a question addressed to Ben's branch.
    const secretId = await privateCopy(ana, modelId, "Undisclosed study");
    const secret = `${modelId}~${secretId}`;
    await ana.save(secret, 'documents.addQuestion(ctx, { id: "q-secret", text: "Unannounced tenant change", askOf: "Mechanical", elementIds: ["lvl"] });', "{ levels: true }");
    const everything = async () => JSON.stringify([
      await ben.call("bim_model_summary", { model_id: mechanical }),
      await ben.call("bim_model_summary", { model_id: modelId }),
      await ben.run(mechanical, READ, READS),
      await ben.run(mechanical, READ, `{ branchQuestions: ["${secretId}"] }`),
      await ben.run(mechanical, READ, '{ branchQuestions: ["Undisclosed study"] }'),
      await ben.call("bim_model_summary", { model_id: secret }),
    ]);
    const unknown = (text: string) => {
      for (const word of ["Unannounced", "q-secret"]) expect(text).not.toContain(word);
    };
    unknown(await everything());
    // Not even that there is a branch Ben can't open: the summary and the general read name only Ben's own list.
    const quiet = JSON.stringify([await ben.call("bim_model_summary", { model_id: mechanical }), await ben.run(mechanical, READ, READS)]);
    // Only the question Ben already answered counts. The private one, addressed to Ben, adds nothing to either number.
    const counted = reported(await ben.run(mechanical, READ, READS))!;
    expect(counted).toMatchObject({ total: 1, waiting: 0 });
    expect(counted).not.toHaveProperty("notRead");
    expect(reported(await ana.run(mechanical, READ, READS))).toMatchObject({ total: 2, waiting: 1 });
    expect(quiet).not.toContain("Undisclosed study");
    expect(quiet).not.toContain(secretId);
    expect(JSON.stringify(reported(await ana.run(electrical, READ, READS)))).toContain("Unannounced tenant change");

    // Let in, Ben reads it. Taken out again, Ben doesn't.
    const grantPath = `/models/${modelId}/copy-access/${secretId}`;
    expect((await post(grantPath, { email: ben.email, copy_access: "read" }, ana.cookie)).status).toBe(303);
    expect(JSON.stringify(reported(await ben.run(mechanical, READ, READS)))).toContain("Unannounced tenant change");
    const benRow = (await app.db.userByEmail(ben.email))!;
    expect((await post(grantPath, { recipient: benRow.id, copy_access: "remove" }, ana.cookie)).status).toBe(303);
    unknown(await everything());
  } finally {
    await ana.client.close();
    await ben.client.close();
  }
}, 240_000);
