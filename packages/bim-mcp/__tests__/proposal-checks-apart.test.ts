/**
 * @jest-environment node
 *
 * A server runs a merge proposal's checks in a process apart
 * (`proposalChecksApart`): it keeps answering people while a building's
 * sheets are laid out, the findings are the ones its own process would give,
 * and checks that crash, run late or answer nonsense reject in words. They
 * never read as passed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import type { ModelState } from "@permitzip/bim-kernel";
import { mergeProposalChecks, type ProposalCheckInput } from "@permitzip/bim-lint";
import { ChildMemory, ShortOfMemoryError, VIEW_RENDER_LIMITS, ViewRenderers } from "@permitzip/bim-mcp";
import { starterModel } from "@permitzip/bim-mcp/local";
import { loadSolidEngine } from "../src/render/solid-engine";

const until = async (ready: () => boolean) => {
  while (!ready()) await new Promise((next) => setTimeout(next, 10));
};

describe("with a stand-in for the process", () => {
  const small = starterModel("checks-apart");
  const input: ProposalCheckInput = { changedIds: ["level-1"] };
  const pools: ViewRenderers[] = [];
  const children: ChildProcess[] = [];

  /** A process that does `then` once it holds the whole model. */
  const pool = (then: string | ((index: number) => string), limits: ConstructorParameters<typeof ViewRenderers>[0] = {}, available: () => number | null = () => null, memory?: ChildMemory) => {
    const made = new ViewRenderers({ checkTimeoutMs: 15_000, ...limits }, () => {
      const child = spawn(process.execPath, ["-e", `
        process.on("message", (m) => { if (m.draw) { ${typeof then === "string" ? then : then(children.length)} } });
        process.on("disconnect", () => process.exit(0));
      `], { stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
      children.push(child);
      return child;
    }, available, memory);
    pools.push(made);
    return made;
  };
  const done = (revision: number) => `
    const none = { error: 0, warning: 0, info: 0 }, ran = { ...none, ran: true };
    process.send({ index: 0, checks: { version: 1, revision: ${revision}, checked: 1, removed: 0, sheets: [], counts: none, total: 0, complete: true, checks: { clash: ran, validation: ran, sheet: ran }, top: [], blocking: false, words: "Checked." } }, () => process.send({ done: true }));`;

  afterEach(() => {
    for (const p of pools.splice(0)) p.close();
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });

  it("rejects in words when the process crashes, is killed or runs late", async () => {
    await expect(pool("process.exit(3)").proposalChecks(small, input)).rejects.toThrow("stopped early (exit 3)");
    // Linux ends this process first when the machine runs out of memory.
    await expect(pool('process.kill(process.pid, "SIGKILL")').proposalChecks(small, input)).rejects.toThrow(ShortOfMemoryError);
    await expect(pool("", { checkTimeoutMs: 700 }).proposalChecks(small, input)).rejects.toThrow("Checking the branch ran past 0.7 s and was stopped");
  });

  it("refuses an answer that isn't checks, or is about another revision", async () => {
    await expect(pool("process.send({ index: 0, checks: { complete: true } }, () => process.send({ done: true }))").proposalChecks(small, input)).rejects.toThrow("can't read");
    await expect(pool(done(small.revision).replace("clash: ran", "clash: { ...ran, ran: false }")).proposalChecks(small, input)).rejects.toThrow("can't read");
    await expect(pool(done(small.revision).replace("sheet: ran", "sheet: { ...ran, error: 1 }")).proposalChecks(small, input)).rejects.toThrow("can't read");
    await expect(pool(done(small.revision + 1)).proposalChecks(small, input)).rejects.toThrow("can't read");
    await expect(pool("process.send({ done: true })").proposalChecks(small, input)).rejects.toThrow();
    expect(await pool(done(small.revision)).proposalChecks(small, input)).toMatchObject({ complete: true, words: "Checked." });
  });

  it("runs one at a time, however long the next one waits, and ends the process of a stopped run", async () => {
    const checks = pool(`setTimeout(() => { ${done(small.revision)} }, 900)`, { checkTimeoutMs: 1500 });
    const all = [checks.proposalChecks(small, input), checks.proposalChecks(small, input), checks.proposalChecks(small, input)];
    await until(() => checks.stats().waiting === 2);
    expect(checks.stats().running).toBe(1);
    // The third waits longer than a run may take. Only its own time counts.
    expect((await Promise.all(all)).map((c) => c.complete)).toEqual([true, true, true]);

    const stop = new AbortController();
    const stopped = pool("").proposalChecks(small, input, { signal: stop.signal });
    await until(() => children.length === 2);
    stop.abort();
    await expect(stopped).rejects.toThrow("The checks were stopped.");
    await until(() => children[1]!.signalCode === "SIGKILL");
  });

  it("keeps what the process prints out of the server's log", async () => {
    // Not with a spy: a file with one builds the whole Showcase for itself (tools/jest/shared-showcase.js).
    const write = process.stderr.write, written: string[] = [];
    process.stderr.write = (text: string | Uint8Array) => written.push(String(text)) > 0;
    try {
      await pool(`process.stderr.write("Room 12 of a made-up clinic\\n", () => { ${done(small.revision)} })`).proposalChecks(small, input);
      children[0]!.kill("SIGKILL");
      await new Promise((closed) => children[0]!.once("close", closed));
      expect(written.join("")).not.toContain("clinic");
    } finally {
      process.stderr.write = write;
    }
  });

  it("adds no process to the pictures' and PDFs' own: checks and a print take turns, and a picture still draws", async () => {
    const checks = pool("setTimeout(() => process.exit(3), 900)");
    const branch = checks.proposalChecks(small, input).catch((err: Error) => err.message);
    const set = checks.sheetDigests(small, { sheetIds: ["a"] } as unknown as Parameters<ViewRenderers["sheetDigests"]>[1], {} as unknown as Parameters<ViewRenderers["sheetDigests"]>[2]).catch((err: Error) => err.message);
    await until(() => children.length === 1);
    expect(checks.stats()).toMatchObject({ running: 1, waiting: 1 });
    const picture = checks.render(small, [{ kind: "view", id: "view-1", label: "Plan" }] as unknown as Parameters<ViewRenderers["render"]>[1]).catch((err: Error) => err.message);
    await until(() => children.length === 2);
    expect(checks.stats()).toMatchObject({ running: VIEW_RENDER_LIMITS.maxRunning, waiting: 1 });
    expect(await branch).toContain("stopped early");
    await Promise.all([set, picture]);
    expect(checks.stats()).toMatchObject({ running: 0, waiting: 0 });
  });

  it("retires idle workers only on shortage, waits for exit, and leaves a running picture alone", async () => {
    const { memoryMb, spareMb, smallCheckIds } = VIEW_RENDER_LIMITS;
    const large = { changedIds: Array.from({ length: smallCheckIds + 1 }, (_, i) => `e${i}`) };
    const needed = memoryMb + spareMb;
    let pressure = false;
    // The first worker holds a picture. Memory only recovers when the idle second worker exits.
    const checks = pool(index => index === 0 ? "" : done(small.revision), {},
      () => pressure && !children[1]?.signalCode ? needed - 1 : needed);
    const controller = new AbortController();
    const picture = checks.render(small, [{ kind: "view", id: "view-1", label: "Plan" }] as unknown as Parameters<ViewRenderers["render"]>[1], { signal: controller.signal });
    const stopped = expect(picture).rejects.toThrow(/stopped/);
    await until(() => children.length === 1);
    try {
      await checks.proposalChecks(small, large);
      await checks.proposalChecks(small, large);
      expect(children).toHaveLength(2); // No pressure: reuse the warm process.
      expect(checks.stats()).toMatchObject({ running: 1, idle: 1 });
      pressure = true;
      expect(await checks.proposalChecks(small, large)).toMatchObject({ complete: true });
      expect(children).toHaveLength(3);
      expect(children[1]!.signalCode).toBe("SIGKILL");
      expect(children[0]!.killed).toBe(false);
      expect(checks.stats()).toMatchObject({ running: 1, idle: 1 });
    } finally {
      controller.abort();
      await stopped;
    }
  });

  it("waits for an already retiring worker before refusing the next queued check", async () => {
    const { memoryMb, spareMb, smallCheckIds } = VIEW_RENDER_LIMITS;
    const large = { changedIds: Array.from({ length: smallCheckIds + 1 }, (_, i) => `e${i}`) };
    const needed = memoryMb + spareMb;
    // Recycling removes the worker from idle immediately. Its memory is still in use until exit.
    const checks = pool(done(small.revision), { maxJobs: 1 },
      () => children[0]?.killed && !children[0].signalCode ? needed - 1 : needed);
    const first = checks.proposalChecks(small, large);
    const second = checks.proposalChecks(small, large);
    await expect(Promise.all([first, second])).resolves.toMatchObject([{ complete: true }, { complete: true }]);
    expect(children).toHaveLength(2);
    expect(children[0]!.signalCode).toBe("SIGKILL");
  });

  it("reclaims a picture that became idle while a branch waited for its share", async () => {
    const { smallCheckMb, spareMb } = VIEW_RENDER_LIMITS;
    const needed = smallCheckMb + spareMb;
    const memory = new ChildMemory(smallCheckMb + 512);
    let pressure = false;
    const checks = pool(index => index === 0 ? 'if (m.finish) process.send({ done: true });' : done(small.revision), {},
      () => pressure && !children[0]?.signalCode ? needed - 1 : needed, memory);
    const picture = checks.render(small, [{ kind: "view", targetId: "a", label: "a", maxPx: 100 }]);
    await until(() => children.length === 1);
    const branch = checks.proposalChecks(small, input);
    await until(() => memory.stats().waiting === 1);
    pressure = true;
    children[0]!.send({ draw: true, finish: true });
    await picture;
    await expect(branch).resolves.toMatchObject({ complete: true });
    expect(children[0]!.signalCode).toBe("SIGKILL");
    expect(memory.stats()).toMatchObject({ processes: 1, waiting: 0 });
  });

  it("can replace its own reserved warm worker if memory drops during the wait", async () => {
    const { smallCheckMb, spareMb } = VIEW_RENDER_LIMITS;
    const needed = smallCheckMb + spareMb;
    const memory = new ChildMemory(smallCheckMb + 512);
    let pressure = false;
    const checks = pool(done(small.revision), {},
      () => pressure && !children[0]?.signalCode ? needed - 1 : needed, memory);
    await checks.proposalChecks(small, input);
    const other = await memory.take({ startMb: smallCheckMb, mostMb: smallCheckMb });
    const branch = checks.proposalChecks(small, input);
    await until(() => memory.stats().waiting === 1);
    expect(checks.stats().idle).toBe(0);
    pressure = true;
    other.release();
    await expect(branch).resolves.toMatchObject({ complete: true });
    expect(children[0]!.signalCode).toBe("SIGKILL");
    expect(children).toHaveLength(2);
    expect(memory.stats()).toMatchObject({ processes: 1, waiting: 0 });
    checks.close();
    await until(() => memory.stats().processes === 0);
  });

  it("still refuses a check if the idle worker exited without freeing enough memory", async () => {
    const { smallCheckMb, spareMb } = VIEW_RENDER_LIMITS;
    let free = smallCheckMb + spareMb;
    const checks = pool(done(small.revision), {}, () => free);
    await checks.proposalChecks(small, input);
    free -= 1;
    await expect(checks.proposalChecks(small, input)).rejects.toThrow(ShortOfMemoryError);
    expect(children).toHaveLength(1);
    expect(children[0]!.signalCode).toBe("SIGKILL");
    expect(checks.stats()).toEqual({ running: 0, waiting: 0, idle: 0 });
  });

  it("doesn't start, or stops, while the machine is short of memory", async () => {
    const { memoryMb, spareMb, smallCheckIds, smallCheckSheets, smallCheckMb } = VIEW_RENDER_LIMITS;
    const sheets = Array.from({ length: smallCheckSheets + 1 }, (_, i) => ({ version: 1, id: `sheet-${i}`, kind: "sheet" as const, number: `A-${i}`, title: "Plan", viewIds: [], props: {} }));
    const drawn = { ...small, elements: { ...small.elements, ...Object.fromEntries(sheets.map((sheet) => [sheet.id, sheet])) } } as unknown as ModelState;
    const onSheets = (count: number) => ({ ...input, changedIds: sheets.slice(0, count).map(({ id }) => id) });
    const changed = (count: number) => ({ ...input, changedIds: Array.from({ length: count }, (_, i) => `e${i}`) });
    // A small branch needs less room to start, and both stop at the same point.
    let free = smallCheckMb + spareMb - 1;
    const checks = pool("", {}, () => free);
    await expect(checks.proposalChecks(small, changed(smallCheckIds))).rejects.toThrow(ShortOfMemoryError);
    free = memoryMb + spareMb - 1;
    await expect(checks.proposalChecks(small, changed(smallCheckIds + 1))).rejects.toThrow(ShortOfMemoryError);
    await expect(checks.proposalChecks(drawn, onSheets(smallCheckSheets + 1))).rejects.toThrow(ShortOfMemoryError);
    expect(children).toHaveLength(0);

    free = smallCheckMb + spareMb;
    const run = checks.proposalChecks(drawn, onSheets(smallCheckSheets));
    const refused = expect(run).rejects.toThrow("short of memory, so it couldn't check the branch");
    await until(() => children.length === 1);
    free = spareMb - 1;
    await refused;
    await until(() => children[0]!.signalCode === "SIGKILL");
  });
});

describe("the process itself", () => {
  let model: ModelState;
  let input: ProposalCheckInput;
  const checks = new ViewRenderers({ checkTimeoutMs: 200_000 }, undefined, () => null);

  beforeAll(async () => {
    await loadSolidEngine();
    model = createShowcaseDemoModel("checks-apart");
    // Modeled parts, walls, a removed opening's host and add-on records, with the first sheets of the set.
    const ids = Object.keys(model.elements);
    input = { changedIds: [...ids.filter((_, i) => i % 9 === 0), ...ids.filter((id) => model.elements[id]?.kind === "sheet"), "gone-1"], removedOpeningHostIds: [ids.find((id) => model.elements[id]?.kind === "wall")!], maxSheets: 5, top: 50 };
  }, 120_000);
  afterAll(() => checks.close());

  it("gives every finding the server's own process would, and leaves the server free to answer meanwhile", async () => {
    // As a page read does: a request comes in, waits for the disk and a turn or two, then answers.
    const server = createServer((_req, res) => void (async () => {
      await readFile(__filename);
      await new Promise((next) => setImmediate(next));
      await readFile(__filename);
      res.end("ok");
    })());
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      let running = true;
      const run = checks.proposalChecks(model, input).finally(() => { running = false; });
      const waits: number[] = [];
      while (running) {
        const asked = performance.now();
        expect(await (await fetch(url)).text()).toBe("ok");
        waits.push(performance.now() - asked);
        await new Promise((next) => setTimeout(next, 20));
      }
      const apart = await run;
      const { changedIds, ...options } = input;
      const here = mergeProposalChecks(model, changedIds, options);
      expect(here.sheets).toHaveLength(5);
      expect(here.total).toBeGreaterThan(0);
      expect(apart).toEqual(here);
      expect(waits.length).toBeGreaterThan(20);
      waits.sort((a, b) => a - b);
      expect(waits[Math.floor(waits.length * 0.9)]).toBeLessThan(250);
    } finally {
      server.close();
    }
  }, 300_000);

  it("is started with nothing of the model in its arguments", async () => {
    let args: readonly string[] = [];
    const { startRenderProcess } = await import("../src/render/thread");
    const seen = new ViewRenderers({ checkTimeoutMs: 200_000 }, (heapMb) => {
      const child = startRenderProcess(heapMb);
      args = child.spawnargs;
      return child;
    }, () => null);
    try {
      await seen.proposalChecks(model, { changedIds: ["level-1"], maxSheets: 0 });
      expect(args.join(" ")).toContain(`--max-old-space-size=${VIEW_RENDER_LIMITS.heapMb}`);
      expect(args.join(" ")).not.toMatch(/checks-apart|level-1/);
    } finally {
      seen.close();
    }
  }, 120_000);
});
