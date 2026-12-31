/** @jest-environment node */
import { resolve } from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { RUNNER_CONTRACT, type ScriptRunResult, type ShowcaseRequest } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer, type BimToolHost } from "../src";
import { applyApprovalHooks, createApplyLedger, markShowcase, setApplyPhase } from "../src/scripts/apply-ledger";
import { createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

const id = "bbbbbbbb-1111-4567-8888-cccccccccccc";
const publish = { action: "publish", id, listed: true, portfolio: false, consent: true } as const;
const script = {
  source: `import { defineScript, rendering } from "@permitzip/bim-script";
    export default defineScript({kind:"layout",reads:{},parameters:{},run(ctx){
      rendering.showcaseRelease(ctx,${JSON.stringify(publish)});
    }});`,
  reads: {},
};
const call = { model_id: "demo", script };
const output = (showcase: ShowcaseRequest) => ({ kind: "edits", label: "Proposed action", steps: 0, batches: [], showcase });

describe("showcase release tool transport", () => {
  let models: LocalModelServer;
  let result: unknown;
  beforeAll(() => installFirstPartyAddOns());
  beforeEach(async () => {
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
    await models.seed(starterModel("other"));
    result = output(publish);
  });
  afterEach(() => models.close());

  async function connect(showcase?: BimToolHost["showcase"]) {
    const runner = {
      id: "fixed",
      limits: RUNNER_CONTRACT,
      async run(): Promise<ScriptRunResult> { return { ok: true, output: result, bytes: 200, ms: 1 }; },
    };
    const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), runner });
    const client = new Client({ name: "release-test", version: "1" });
    const server = createBimToolServer({ host: { ...host, showcase }, schemas: LOCAL_SCHEMAS });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    async function send(name: string, args: Record<string, unknown>) {
      const reply = await client.callTool({ name, arguments: args });
      expect(reply.isError).toBeFalsy();
      const [block] = z.array(z.looseObject({ text: z.string() })).parse(reply.content);
      return z.record(z.string(), z.unknown()).parse(JSON.parse(block?.text ?? ""));
    }
    return {
      preview: () => send("bim_run_script", call),
      apply: (args: Record<string, unknown>) => send("bim_apply_output", args),
      close: () => client.close(),
    };
  }

  it("requires a release authority and refuses mixed operations before the host sees them", async () => {
    const local = await connect();
    expect(await local.preview()).toMatchObject({ status: "refused", message: expect.stringContaining("does not host") });
    result = output({ action: "status" });
    expect(await local.preview()).toMatchObject({ status: "reported", showcase: { available: false } });
    await local.close();
    const authority = jest.fn(async () => ({}));
    const hosted = await connect(authority);
    result = { ...output(publish), reviewActions: true };
    expect(await hosted.preview()).toMatchObject({ status: "refused" });
    expect(authority).not.toHaveBeenCalled();
    await hosted.close();
  });

  it("binds a cover preview to the chosen image, current cover version and publication state", async () => {
    const writes: ShowcaseRequest[] = [];
    const hosted = await connect(async (_extra, _model, _revision, request, apply) => {
      if (apply) writes.push(request);
      return { action: request.action };
    });
    try {
      const cover = { action: "cover", id, link: null, source: "render", file: "front", coverVersion: "original" } as const;
      result = output(cover);
      const preview = await hosted.preview();
      expect(preview).toMatchObject({ status: "previewed", nothing_changed: true, action: "cover" });
      const args = z.looseObject({ args: z.record(z.string(), z.unknown()) }).parse(preview.apply_with).args;
      expect(args.approval).toBe("ask_every_time");
      for (const changed of [
        { ...cover, file: "back" }, { ...cover, coverVersion: id }, { ...cover, link: id, consent: true as const },
      ]) {
        result = output(changed);
        expect(await hosted.apply(args)).toMatchObject({ status: "stale_preview" });
      }
      expect(writes).toEqual([]);
      result = output(cover);
      expect(await hosted.apply(args)).toMatchObject({ status: "saved", action: "cover" });
      expect(writes).toEqual([cover]);
    } finally { await hosted.close(); }
  });

  it("keeps status read-only, checks the preview, and asks the host on retries even without a model edit", async () => {
    let allowed = true;
    const writes: ShowcaseRequest[] = [];
    const hosted = await connect(async (_extra, model, revision, request, apply) => {
      if (!allowed) throw new Error("Company access revoked.");
      if (apply) writes.push(request);
      return { model, revision, ...(apply ? { url: "https://example.org/example" } : {}) };
    });
    result = output({ action: "status" });
    const status = await hosted.preview();
    expect(status).toMatchObject({ status: "reported", showcase: { model: "demo", revision: 0 } });
    expect(status.apply_with).toBeUndefined();
    result = output(publish);
    const preview = await hosted.preview();
    expect(preview).toMatchObject({ status: "previewed", nothing_changed: true, apply_with: {
      tool: "bim_apply_output", args: { script, approval: "ask_every_time", base_revision: 0, steps: 1 },
    } });
    const args = z.looseObject({ args: z.record(z.string(), z.unknown()) }).parse(preview.apply_with).args;
    expect(args.branch).toBeUndefined();
    expect(await hosted.apply({ ...args, approval: "session_allowed" })).toMatchObject({ status: "refused" });
    expect(await hosted.apply({ ...args, base_revision: 1 })).toMatchObject({ status: "stale_preview" });
    expect(await hosted.apply({ ...args, model_id: "other" })).toMatchObject({ status: expect.stringMatching(/refused|stale_preview/) });
    result = output({ ...publish, portfolio: true });
    expect(await hosted.apply(args)).toMatchObject({ status: "stale_preview" });
    result = output(publish);
    const fresh = await connect(async () => { throw new Error("Must never reach the host."); });
    expect(await fresh.apply(args)).toMatchObject({ status: "refused", message: expect.stringContaining("No matching showcase preview") });
    await fresh.close();
    expect(writes).toEqual([]);
    expect(await hosted.apply(args)).toMatchObject({ status: "saved", showcase: { url: "https://example.org/example" } });
    allowed = false;
    const denied = await hosted.apply(args);
    expect(denied).toMatchObject({ status: "refused", message: "Company access revoked." });
    expect(denied.showcase).toBeUndefined();
    expect(writes).toEqual([publish]);
    await hosted.close();
  });
});

it("returns to the release authority after a pending apply, without retaining a withdrawn link", async () => {
  const settled = Promise.withResolvers<void>();
  const approved = Promise.withResolvers<void>();
  const ledger = createApplyLedger({ answerMs: 5, ended: () => settled.resolve() });
  const work = jest.fn(async () => {
    const apply_id = markShowcase("publish");
    await approved.promise;
    return { content: [{ type: "text" as const, text: JSON.stringify({ apply_id, status: "saved", kind: "showcase", link: id }) }] };
  });
  const call = { key: "release", callerId: "owner", modelId: "demo", extra: {}, work, stillAllowed: async () => true };
  const pending = await ledger.answer(call);
  expect(pending.content[0]).toMatchObject({ text: expect.stringContaining("pending") });
  approved.resolve();
  await settled.promise;
  const withdrawn = { content: [{ type: "text" as const, text: '{"status":"refused"}' }] };
  const retry = await ledger.answer({ ...call, work: async () => withdrawn });
  expect(retry).toEqual(withdrawn);
  expect(work).toHaveBeenCalledTimes(1);
});

it.each([
  ["meetingLink", "book a time", true],
  ["revokeMeetingLink", "disables booking", false],
  ["save", "private snapshot", true],
  ["publish", "public", true],
  ["publish", "public", false],
  ["cover", "private snapshot", false],
  ["withdraw", "retire", true],
] as const)("identifies the %s approval without disclosing release data (%s, URL %s)", async (action, hint, withUrl) => {
  const gate = Promise.withResolvers<void>();
  const ledger = createApplyLedger({ answerMs: 5 });
  const work = async () => {
    markShowcase(action);
    setApplyPhase("approval");
    applyApprovalHooks()?.waiting({ message: "Approve release private-details", ...(withUrl ? { url: "https://example.org/approve" } : {}) });
    await gate.promise;
    return { content: [{ type: "text" as const, text: "{}" }] };
  };
  try {
    const reply = await ledger.answer({ key: "release", callerId: "owner", modelId: "demo", extra: {}, work, stillAllowed: async () => true });
    const body = z.object({ kind: z.string(), action: z.string(), message: z.string(), next: z.string(), approval_url: z.string().optional() })
      .parse(JSON.parse(z.object({ text: z.string() }).parse(reply.content[0]).text));
    expect(body).toMatchObject({ kind: "showcase", action });
    expect(body.approval_url).toBe(withUrl ? "https://example.org/approve" : undefined);
    expect(body.message).toContain("owner");
    expect(body.message).not.toContain("Nothing is saved");
    expect(JSON.stringify(reply)).not.toContain("private-details");
    expect(body.next).toContain(hint);
    expect(body.next).toContain("status");
    if (action === "meetingLink" || action === "revokeMeetingLink") {
      expect(body.next).toContain("link status in Meet");
      expect(body.next).not.toContain("rendering.showcaseRelease");
    }
    expect(body.next.includes("retire")).toBe(action === "withdraw");
  } finally {
    gate.resolve();
  }
});
