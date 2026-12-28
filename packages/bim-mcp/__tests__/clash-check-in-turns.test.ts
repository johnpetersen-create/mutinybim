/**
 * @jest-environment node
 *
 * The clash checks of a preview read the whole model on the thread that
 * answers everyone. They run in turns, one check at a time for the process,
 * with the same answer as in one piece, and stop once nobody waits.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { ALL_RULES, type RuleDef } from "@permitzip/bim-lint";
import { evaluateClashReport, LANDED_FINDINGS_MS } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer, type ToolResult } from "../src";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";
import { ABANDONED_AFTER_MS, abandonedRunSignal, createApplyLedger, reportLongCallProgress } from "../src/scripts/apply-ledger";
import { oneClashCheckAtATime, oneLandedCheckAtATime } from "../src/scripts/tools";
import { GRID_DUCTS, GRID_PIPES, crossingGridModel } from "../testing/crossing-grid";
import { withSuiteRunner } from "../testing/local-runner";

const REPO_ROOT = resolve(__dirname, "../../..");
const runner = withSuiteRunner(REPO_ROOT);
const MEMBERS = GRID_DUCTS + GRID_PIPES;
/** How long each element's check is made to take, as on a model of detailed parts. */
const SLOW_MS = 5;
/** At that pace a turn of 12 ms holds three, and a slower machine holds fewer. The two over allow for a check already begun. */
const PER_TURN = 5;

const script = (body: string) => `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { ${body} } });
`;
const NOTHING = script(`ctx.report("answer", 0);`);
const MOVE_ALL = script(`ctx.edit({ type: "move_elements", ids: ctx.model.ofKind("run_segment").map((e) => e.id), delta: { x: 10, y: 0 } });`);

let models: LocalModelServer;
let host: ReturnType<typeof createLocalHost>;
const clients: Client[] = [];
async function connect(): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "clash-check-in-turns", version: "1.0.0" });
  await Promise.all([createBimToolServer({ schemas: LOCAL_SCHEMAS, host }).connect(b), client.connect(a)]);
  clients.push(client);
  return client;
}
beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer();
  await models.seed(crossingGridModel("grid"));
  host = createLocalHost({ server: models, repoRoot: REPO_ROOT, runner, approve: "auto" });
  // Bundle before the client's own deadline starts, even on a cold machine.
  await expect(runner.availability()).resolves.toEqual({ ok: true });
  // The first run loads the kit and the part geometry engine.
  await preview(await connect(), NOTHING);
}, 180_000);
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});
afterAll(async () => {
  for (const client of clients) await client.close();
  host.dispose();
  await models.close();
});

/** Every run of the hard clash rule, and every turn other work got, in order. */
function watchTurns() {
  const order: ("other" | object)[] = [];
  const rule = ALL_RULES.find((r) => r.id === "clash-hard") as RuleDef;
  const run = rule.run.bind(rule);
  jest.spyOn(rule, "run").mockImplementation((ctx, el) => {
    order.push(ctx);
    for (const until = performance.now() + SLOW_MS; performance.now() < until;);
    run(ctx, el);
  });
  let watching = true;
  const other = () => {
    order.push("other");
    if (watching) setTimeout(other, 0);
  };
  setTimeout(other, 0);
  return {
    checks: () => order.filter((o) => o !== "other"),
    longest: () => order.reduce<{ most: number; now: number }>((s, o) => {
      const now = o === "other" ? 0 : s.now + 1;
      return { most: Math.max(s.most, now), now };
    }, { most: 0, now: 0 }).most,
    stop: () => { watching = false; },
  };
}

async function preview(client: Client, source: string, clashes?: Record<string, unknown>) {
  const answer = await client.callTool({ name: "bim_run_script", arguments: { model_id: "grid", script: { source }, ...(clashes ? { clashes } : {}) } });
  const text = (answer.content as { readonly text?: string }[])[0]?.text ?? "";
  return JSON.parse(text) as { readonly clashes?: { readonly total: number; readonly findings: unknown }; readonly status: string };
}

it("answers others while a report on the whole model runs, with the answer it gives in one piece", async () => {
  const client = await connect();
  const once = evaluateClashReport(crossingGridModel("grid"), { scope: "all", maxFindings: 100 });
  const turns = watchTurns();
  const { clashes } = await preview(client, NOTHING, { scope: "all", max_findings: 100 });
  turns.stop();
  expect(turns.checks().length).toBe(MEMBERS);
  expect(turns.longest()).toBeLessThanOrEqual(PER_TURN);
  expect(clashes?.total).toBe(once.total);
  expect(clashes?.findings).toMatchObject(JSON.parse(JSON.stringify(once.findings)) as object);
}, 60_000);

it("lets others run during both passes of a clash comparison", async () => {
  const client = await connect();
  const turns = watchTurns();
  const { clashes } = await preview(client, NOTHING, { scope: "all", compare: true });
  turns.stop();
  expect(turns.checks()).toHaveLength(2 * MEMBERS);
  expect(turns.longest()).toBeLessThanOrEqual(PER_TURN);
  expect(clashes?.total).toBeGreaterThan(0);
  expect(clashes).toMatchObject({ changes: { introduced: 0, retained: clashes?.total, resolved: 0 } });
}, 60_000);

it("answers others while a preview checks its own edits", async () => {
  const client = await connect();
  const turns = watchTurns();
  expect((await preview(client, MOVE_ALL)).status).toBe("previewed");
  turns.stop();
  expect(turns.checks().length).toBe(MEMBERS);
  expect(turns.longest()).toBeLessThanOrEqual(PER_TURN);
}, 60_000);

it("two people's reports run one after the other, never two models' worth at once", async () => {
  const [one, two] = [await connect(), await connect()];
  const turns = watchTurns();
  await Promise.all([preview(one, NOTHING, { scope: "all" }), preview(two, NOTHING, { scope: "all", max_findings: 5 })]);
  turns.stop();
  const checks = turns.checks();
  expect(checks.length).toBe(2 * MEMBERS);
  expect(new Set(checks.slice(0, MEMBERS)).size).toBe(1);
  expect(new Set(checks.slice(MEMBERS)).size).toBe(1);
}, 60_000);

it("a save waits for a preview's index, keeps its deadline and still checks if the preview stops", async () => {
  jest.useFakeTimers();
  const held = Promise.withResolvers<void>();
  const running = oneClashCheckAtATime(() => held.promise);
  const deadline = performance.now() + LANDED_FINDINGS_MS;
  const verify = jest.fn((endsAt: number) => Promise.resolve(endsAt));
  const saved = oneLandedCheckAtATime(verify);
  await jest.advanceTimersByTimeAsync(100);
  expect(verify).not.toHaveBeenCalled();
  held.reject(new Error("preview stopped"));
  await expect(running).rejects.toThrow("preview stopped");
  await expect(saved).resolves.toBe(deadline);
  expect(verify).toHaveBeenCalledTimes(1);
});

describe("a run nobody waits for any more", () => {
  const ended: ToolResult = { content: [{ type: "text", text: JSON.stringify({ status: "reported" }) }] };
  /** A call whose client can leave, on a run that ends when told to. */
  function setup(tool: "bim_run_script" | "bim_apply_output", start: () => void = () => undefined) {
    jest.useFakeTimers();
    const ledger = createApplyLedger({ tool });
    let signal: AbortSignal | undefined;
    const finish = Promise.withResolvers<ToolResult>();
    const work = jest.fn(async () => {
      signal = abandonedRunSignal();
      start();
      return finish.promise;
    });
    const call = () => {
      const client = new AbortController();
      const answer = ledger.answer({ key: "k", callerId: "owner", modelId: "demo", extra: {}, left: client.signal, work, stillAllowed: async () => true });
      return { answer, leave: () => client.abort() };
    };
    return { call, work, finish: () => finish.resolve(ended), stopped: () => signal?.aborted };
  }

  it("stops, and the same call later starts again", async () => {
    const { call, work, stopped } = setup("bim_run_script");
    call().leave();
    await jest.advanceTimersByTimeAsync(ABANDONED_AFTER_MS - 1);
    expect(stopped()).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(stopped()).toBe(true);
    void call();
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("goes on for a client that gave up and sent the call again", async () => {
    const { call, work, finish, stopped } = setup("bim_run_script");
    call().leave();
    await jest.advanceTimersByTimeAsync(ABANDONED_AFTER_MS - 1);
    const again = call();
    await jest.advanceTimersByTimeAsync(10 * ABANDONED_AFTER_MS);
    expect(stopped()).toBe(false);
    finish();
    expect(await again.answer).toEqual(ended);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("goes on once it answered pending: the same call reads its files later", async () => {
    const { call, stopped } = setup("bim_run_script", () => reportLongCallProgress({ done: 0.1, message: "Rendering." }));
    const first = call();
    await jest.advanceTimersByTimeAsync(60_000);
    await first.answer;
    first.leave();
    await jest.advanceTimersByTimeAsync(10 * ABANDONED_AFTER_MS);
    expect(stopped()).toBe(false);
  });

  it("never stops an apply, which may still save", async () => {
    const { call, stopped } = setup("bim_apply_output");
    call().leave();
    await jest.advanceTimersByTimeAsync(10 * ABANDONED_AFTER_MS);
    expect(stopped()).toBe(false);
  });
});
