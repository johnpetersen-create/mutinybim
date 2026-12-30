/**
 * @jest-environment node
 *
 * A server render (rendering.renderStill / renderFlythrough) can outlast the
 * 60 s an MCP client waits for a tool call. A read-only bim_run_script that
 * renders answers "pending" once the render starts, through the same ledger
 * a long bim_apply_output uses; the render goes on, and the same call again
 * reads the run's answer with its file, rendered once. A client that sends a
 * progressToken hears how far the render is. A run that renders nothing
 * answers when it ends, as before.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Progress } from "@modelcontextprotocol/sdk/types.js";
import { AgentSession, agentActor } from "@permitzip/bim-sync";
import type { ModelState } from "@permitzip/bim-kernel";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost, type ToolResult } from "../src";
import { runExample } from "../src/examples";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";
import { createApplyLedger, reportLongCallProgress } from "../src/scripts/apply-ledger";
import { encodePng } from "../src/render/encode";
import { exportScriptRequests, stillPreviewOf } from "../src/scripts/export-files";
import { withSuiteRunner } from "../testing/local-runner";

type Body = Record<string, unknown>;

const REPO_ROOT = resolve(__dirname, "../../..");
const runner = withSuiteRunner(REPO_ROOT);

/** Below what any render here takes: a call that blocked past it would have timed out at the client. */
const ANSWER_MS = 150;

const PAVILION = `import { building, defineScript, documents, units } from "@permitzip/bim-script";
const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  building.floor(ctx, { level, points: [at(-20, -20), at(40, -20), at(40, 30), at(-20, 30)], thickness: inch(6) });
  building.walls(ctx, { level, points: [at(0, 0), at(20, 0), at(20, 12), at(0, 12)], closed: true, thickness: inch(8), height: ft(10) });
  documents.sheet(ctx, { number: "G-001", name: "Cover" });
  documents.sheet(ctx, { number: "A-001", name: "Notes" });
  ctx.label("A small pavilion to render");
} });`;

const RENDER = `import { defineScript, rendering, units } from "@permitzip/bim-script";
const { ft } = units;
export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
  rendering.renderStill(ctx, { eye: [ft(-24), ft(-26), ft(14)], target: [ft(10), ft(6), ft(4)], fovDeg: 50, width: 320, height: 200, samples: 32, timeOfDay: 14, label: "Pavilion", fileName: "pavilion.png" });
  ctx.label("Render the pavilion");
} });`;

const saved = (status: string): ToolResult => ({ content: [{ type: "text", text: JSON.stringify({ status }) }] });

describe("the run ledger", () => {
  afterEach(() => jest.useRealTimers());

  it("answers a run that renders nothing when it ends, however long it takes", async () => {
    jest.useFakeTimers();
    const ledger = createApplyLedger({ tool: "bim_run_script", answerMs: ANSWER_MS });
    const work = jest.fn(() => new Promise<ToolResult>((done) => setTimeout(() => done(saved("reported")), 5_000)));
    const answer = ledger.answer({ key: "slow-run", callerId: "owner", modelId: "demo", extra: {}, work, stillAllowed: async () => true });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(await answer).toEqual(saved("reported"));
  });

  it("answers pending once a render starts, with its progress, and sends progress to a client that asked", async () => {
    jest.useFakeTimers();
    const ledger = createApplyLedger({ tool: "bim_run_script", answerMs: ANSWER_MS });
    const sent: { method: string; params?: Record<string, unknown> }[] = [];
    const extraFor = (progressToken: string) => ({ _meta: { progressToken }, sendNotification: async (n: { method: string; params?: Record<string, unknown> }) => void sent.push(n) });
    const finished = Promise.withResolvers<ToolResult>();
    const work = jest.fn(async () => {
      await new Promise((r) => setTimeout(r, 1_000));
      reportLongCallProgress({ done: 0, message: "Rendering still \"Pavilion\" on the server: 0% traced." });
      await new Promise((r) => setTimeout(r, 50));
      reportLongCallProgress({ done: 0.4, message: "Rendering still \"Pavilion\" on the server: 40% traced." });
      return finished.promise;
    });
    const call = (extra: unknown) => ledger.answer({ key: "render-run", callerId: "owner", modelId: "demo", extra, work, stillAllowed: async () => true });
    const body = async (answer: Promise<ToolResult>) => JSON.parse(((await answer).content[0] as { text: string }).text) as Body;

    // Past the answer budget, still running the script: no pending yet. The render starts at 1 s: pending at once.
    const first = call(extraFor("tok-1"));
    await jest.advanceTimersByTimeAsync(1_000);
    const pending = await body(first);
    expect(pending).toMatchObject({ status: "pending", waiting_for: "rendering", progress_percent: 0, model_id: "demo" });
    expect(pending.run_id).toMatch(/^run_/);
    expect(String(pending.next)).toContain("bim_run_script again with exactly the same arguments");
    expect(String(pending.message)).toBe("Not finished yet: Rendering still \"Pavilion\" on the server: 0% traced.");

    // The same call again joins the render: it hears the progress so far and each rise, then answers pending again.
    const again = call(extraFor("tok-2"));
    await jest.advanceTimersByTimeAsync(ANSWER_MS);
    expect(await body(again)).toMatchObject({ status: "pending", run_id: pending.run_id, progress_percent: 40 });
    expect(sent.map((n) => [n.method, n.params?.progressToken, n.params?.progress, n.params?.total])).toEqual([
      ["notifications/progress", "tok-1", 0, 100],
      // A joining call hears where the render is when it joins, then each rise.
      ["notifications/progress", "tok-2", 0, 100],
      ["notifications/progress", "tok-2", 40, 100],
    ]);

    finished.resolve(saved("reported"));
    await jest.advanceTimersByTimeAsync(0);
    expect(await body(call({}))).toEqual({ status: "reported", run_id: pending.run_id });
    expect(work).toHaveBeenCalledTimes(1);
  });
});

describe("bim_run_script answers pending while it renders", () => {
  let model: ModelState;
  let models: LocalModelServer;
  let exportsDir: string;
  let client: Client | undefined;

  beforeAll(async () => {
    model = (await runExample(PAVILION, { repoRoot: REPO_ROOT, modelId: "render-demo", runner })).model;
  }, 120_000);
  beforeEach(async () => {
    models = startInMemoryModelServer();
    await models.seed(model);
    exportsDir = mkdtempSync(join(tmpdir(), "render-pending-"));
  });
  afterEach(async () => {
    await client?.close();
    await models.close();
    rmSync(exportsDir, { recursive: true, force: true });
  });

  const png = encodePng(new Uint8Array(24 * 16 * 3), 24, 16);
  const savedStills = (batch: Uint8Array[], previewStill = true, head = model) => exportScriptRequests(head,
    batch.map((_, i) => ({
      target: "still", scope: { kind: "model" }, label: String(i),
      render: { kind: "still", width: 24, height: 16, samples: 1, bounces: 1 },
    })), {
      previewStill,
      renderer: async (_, req) => ({ bytes: batch[Number(req.label)]!, extension: ".png", mime: "image/png", summary: "", warnings: [], counts: {}, metadata: {} }),
      persist: async () => ({ downloadUrl: "https://example.test/view.png" }),
    });

  it("retains only the first eligible PNG with its saved file, outside the JSON receipt", async () => {
    const tooLarge = encodePng(new Uint8Array(24 * 16 * 3), 24, 16, { comment: "x".repeat(768 * 1024) });
    const wrongSize = encodePng(new Uint8Array(16 * 16 * 3), 16, 16);
    expect(stillPreviewOf(await savedStills([new Uint8Array(10), wrongSize]))).toBeUndefined();
    expect(stillPreviewOf(await savedStills([tooLarge, png]))).toEqual({ fileIndex: 2, png });
    const files = await savedStills([png, png]);
    expect(files).toHaveLength(2);
    expect(stillPreviewOf(files)).toEqual({ fileIndex: 1, png });
    expect(stillPreviewOf(files.slice(1))).toBeUndefined();
    expect(stillPreviewOf(await savedStills([png], false))).toBeUndefined();
    expect(JSON.stringify(files)).not.toContain('"0":137');
  });

  async function connect(overrides: Partial<BimToolHost> = {}) {
    const base = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, exportsDir });
    const host: BimToolHost = { ...base, applyAnswerMs: ANSWER_MS, ...overrides };
    const server = createBimToolServer({ schemas: LOCAL_SCHEMAS, host });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const connected = new Client({ name: "render-pending-test", version: "1.0.0" });
    client = connected;
    await Promise.all([server.connect(b), connected.connect(a)]);
    const progress: Progress[] = [];
    const images: string[] = [];
    const call = async (args: Body, name = "bim_run_script"): Promise<Body> => {
      const read = await connected.callTool({ name, arguments: args }, undefined, { onprogress: (p) => progress.push(p) });
      for (const part of read.content as { type: string; data: string }[]) if (part.type === "image") images.push(part.data);
      return JSON.parse((read.content as { text: string }[])[0]!.text) as Body;
    };
    return { call, progress, images, check: (args: Body) => call(args, "bim_check_output"), close: () => connected.close() };
  }

  it("joins an in-flight render across sessions of one grant and rechecks access before returning its receipt", async () => {
    const kept = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, exportsDir });
    const ledger = createApplyLedger({ answerMs: ANSWER_MS });
    const renders = createApplyLedger({ tool: "bim_run_script", answerMs: ANSWER_MS });
    const finish = Promise.withResolvers<void>();
    const write = jest.fn(async () => {
      reportLongCallProgress({ done: 0.5, message: "Rendering Pavilion" });
      await finish.promise;
      return savedStills([png]);
    });
    let allowed = true;
    const session = (scopeId: string) => connect({
      previews: kept.previews!, exportFiles: write, canReadApplyResult: async () => allowed,
      applyResume: { scopeId, ledger, renders },
    });
    const first = await session("grant");
    const target = { model_id: "render-demo", branch: "main" };
    const checked = await first.check({ ...target, script: { source: RENDER, reads: {} } });
    expect(checked.script_id).toEqual(expect.any(String));
    const args = { ...target, script: { id: checked.script_id } };
    const pending = await first.call(args);
    expect(pending).toMatchObject({ status: "pending", progress_percent: 50 });
    await first.close();
    const other = await session("another");
    expect((await other.call({ ...args, resume_render: pending.resume_render })).status).toBe("refused");
    expect(write).toHaveBeenCalledTimes(1);
    const distinct = await other.call(args);
    expect(distinct.status).toBe("pending");
    expect(distinct.run_id).not.toBe(pending.run_id);
    await other.close();
    const again = await session("grant");
    try {
      expect(await again.call({ ...args, resume_render: pending.resume_render })).toMatchObject({
        status: "pending", run_id: pending.run_id, progress_percent: 50, resume_render: pending.resume_render,
      });
      expect(write).toHaveBeenCalledTimes(2);
      finish.resolve();
      allowed = false;
      expect(await again.call(args)).toMatchObject({ status: "refused" });
      expect(again.images).toEqual([]);
      allowed = true;
      expect(await again.call(args)).toMatchObject({ status: "reported", run_id: pending.run_id, still_preview: { image_index: 1, file_index: 1 } });
      expect(again.images).toEqual([Buffer.from(png).toString("base64")]);
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      finish.resolve();
      kept.dispose();
    }
  }, 120_000);

  it("retrieves a named pending still after another save without treating the next request as a retry", async () => {
    const kept = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, exportsDir });
    const ledger = createApplyLedger({ answerMs: ANSWER_MS });
    const renders = createApplyLedger({ tool: "bim_run_script", answerMs: ANSWER_MS });
    const finish = Promise.withResolvers<void>();
    const published = Promise.withResolvers<void>();
    const write = jest.fn(async (_extra: unknown, _args: unknown, head: ModelState) => {
      reportLongCallProgress({ done: 0.5, message: "Rendering Pavilion" });
      await finish.promise;
      const files = await savedStills([png], true, head);
      published.resolve();
      return files;
    });
    let allowed = true;
    const session = () => connect({
      previews: kept.previews!, exportFiles: write, canReadApplyResult: async () => allowed,
      applyResume: { scopeId: "owner-grant", ledger, renders },
    });
    const target = { model_id: model.modelId, branch: "main" };
    try {
      const first = await session();
      const source = RENDER.replace('ctx.label("Render the pavilion")', 'ctx.report("Current review", "Pavilion")');
      const checked = await first.check({ ...target, script: { source } });
      const args = { ...target, script: { id: checked.script_id } };
      const start = await first.call(args);
      expect(start.status).toBe("pending");
      await first.close();
      finish.resolve();
      await published.promise;
      const editor = await AgentSession.open({
        url: models.url, token: "local", modelId: model.modelId,
        actor: agentActor("other-user", "concurrent-edit", "Other editor"), socketFactory: models.socketFactory,
      });
      try {
        const saved = await editor.edit({ type: "create_level", levelId: "upper", name: "Upper", elevationMm: 4000 }, { idempotencyKey: "render-test-upper" });
        expect(saved.status).toBe("saved");
      } finally {
        editor.close();
      }
      const again = await session();
      const resume_render = { run_id: start.run_id, revision: model.revision };
      const poll = { ...args, resume_render };
      expect(start.resume_render).toEqual(resume_render);
      expect((await again.call({ ...args, resume_render: { ...resume_render, revision: model.revision + 1 } })).status).toBe("refused");
      expect((await again.call({ ...args, resume_render: { ...resume_render, run_id: "run_000000000000000000000000" } })).status).toBe("refused");
      allowed = false;
      expect((await again.call(poll)).status).toBe("refused");
      expect(again.images).toEqual([]);
      allowed = true;
      const receipt = await again.call(poll);
      expect(receipt).toMatchObject({
        status: "reported", run_id: start.run_id, revision: model.revision, current_revision: model.revision + 1,
        exported_files: [{ revision: model.revision }],
      });
      expect(receipt).not.toHaveProperty("report");
      expect(again.images).toHaveLength(1);
      expect(write).toHaveBeenCalledTimes(1);
      expect((await again.call(poll)).status).toBe("refused");
      expect(write).toHaveBeenCalledTimes(1);
      await again.call(args);
      expect(write).toHaveBeenCalledTimes(2);
      expect(write.mock.calls[1]?.[2].revision).toBe(model.revision + 1);
    } finally {
      finish.resolve();
      kept.dispose();
    }
  }, 120_000);

  it("resumes a slow sheet PDF across connections without repeating the print or sharing other results", async () => {
    const ledger = createApplyLedger({ answerMs: ANSWER_MS });
    const renders = createApplyLedger({ tool: "bim_run_script", answerMs: ANSWER_MS });
    const finish = Promise.withResolvers<void>();
    const write = jest.fn<ReturnType<NonNullable<BimToolHost["exportFiles"]>>, Parameters<NonNullable<BimToolHost["exportFiles"]>>>(
      async (_extra, _args, head, requests) => {
        reportLongCallProgress({ done: 0, message: "Printing two sheets" });
        await finish.promise;
        return exportScriptRequests(head, requests, { persist: async () => ({ downloadUrl: "https://example.test/set.pdf" }) });
      },
    );
    let allowed = true;
    const session = (scopeId: string) => connect({
      exportFiles: write, canReadApplyResult: async () => allowed, applyResume: { scopeId, ledger, renders },
    });
    const source = `import { defineScript, documents } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { kinds: ["sheet"] }, parameters: {}, run(ctx) {
        ctx.report("Count", ctx.model.ofKind("sheet").length);
        documents.exportModel(ctx, { format: "pdf", scope: { sheets: ["G-001", "A-001"] }, fileName: "set.pdf" });
      } });`;
    const args = { model_id: "render-demo", script: { source } };
    try {
      const first = await session("grant");
      const pending = await first.call(args);
      expect(pending).toMatchObject({ status: "pending", waiting_for: "rendering" });
      await first.close();
      const again = await session("grant");
      expect(await again.call(args)).toMatchObject({ status: "pending", run_id: pending.run_id });
      expect(write).toHaveBeenCalledTimes(1);
      const other = await session("other");
      const distinct = await other.call(args);
      expect(distinct.status).toBe("pending");
      expect(distinct.run_id).not.toBe(pending.run_id);
      await other.close();
      finish.resolve();
      allowed = false;
      expect(await again.call(args)).toMatchObject({ status: "refused" });
      allowed = true;
      let result = await again.call(args);
      for (let i = 0; i < 20 && result.status === "pending"; i++) result = await again.call(args);
      expect(result).toMatchObject({
        status: "reported", run_id: pending.run_id, report: [{ label: "Count", value: 2 }],
        exported_files: [{ file_name: "set.pdf", mime: "application/pdf", revision: model.revision }],
      });
      expect(write).toHaveBeenCalledTimes(2);
      await again.close();
    } finally {
      finish.resolve();
    }
  }, 120_000);

  it("answers pending, then reads the run's file back by repeating the call, rendered once", async () => {
    const { call, progress, images } = await connect();
    const args = { model_id: "render-demo", script: { source: RENDER } };
    const first = await call(args);
    expect(first).toMatchObject({ status: "pending", waiting_for: "rendering", model_id: "render-demo" });
    expect(first.run_id).toMatch(/^run_[0-9a-f]{24}$/);
    expect(String(first.message)).toMatch(/^Not finished yet: Rendering still "Pavilion" on the server: \d+% traced\.$/);

    let read: Body = first;
    for (let i = 0; i < 120 && read.status === "pending"; i++) {
      read = await call(args);
      if (read.status === "pending") expect(read.run_id).toBe(first.run_id);
    }
    expect(read.status).not.toBe("pending");
    expect(read.run_id).toBe(first.run_id);
    const files = read.exported_files as { file_name: string; mime: string; file_path: string; metadata: { render: { width: number; height: number } } }[];
    expect(files).toHaveLength(1);
    expect(read.still_preview).toEqual({ image_index: 1, file_index: 1 });
    expect(images).toHaveLength(1);
    expect(files[0]).toMatchObject({ mime: "image/png", metadata: { render: { width: 320, height: 200 } } });
    // One render, however often the call was sent.
    expect(readdirSync(join(exportsDir, "render-demo")).filter((f) => f.endsWith(".png"))).toHaveLength(1);

    // The client sent a progressToken with every call: it heard the render's progress, never falling.
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((p) => p.total === 100 && /^Rendering still "Pavilion" on the server: \d+% traced\.$/.test(String(p.message)))).toBe(true);
  }, 120_000);
});
