/**
 * @jest-environment node
 *
 * Every process a server starts shares one memory budget
 * (`src/child-memory.ts`): together they never hold more than the machine can
 * give, someone's request goes ahead of background work, and what can't run
 * is refused in words. The children here are made up.
 */
import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { builtinCategoryRegistry, type ModelState } from "@permitzip/bim-kernel";
import { CHILD_MEMORY, CHILD_SHARES, ChildMemory, childMemoryLimitMb, execNodeWithin, residentMb, residentTreeMb, ShortOfMemoryError, VIEW_RENDER_LIMITS, ViewRenderers, type MemoryAsk, type MemoryShare } from "@permitzip/bim-mcp";
import { starterModel } from "@permitzip/bim-mcp/local";

const until = async (ready: () => boolean) => {
  while (!ready()) await new Promise((next) => setTimeout(next, 5));
};
const job = (startMb: number, more: Partial<MemoryAsk> = {}): MemoryAsk => ({ startMb, mostMb: startMb, ...more });

/** What the server logs, instead of printing it. */
const logged: unknown[][] = [];
const warn = console.warn;
beforeEach(() => {
  logged.length = 0;
  console.warn = (...said: unknown[]) => void logged.push(said);
});
afterEach(() => { console.warn = warn; });

describe("the budget", () => {
  /** Asks in order and notes who starts. */
  const line = (memory: ChildMemory) => {
    const started: string[] = [];
    const shares = new Map<string, MemoryShare>();
    const ask = (name: string, wants: MemoryAsk) => memory.take(wants).then((share) => {
      started.push(name);
      shares.set(name, share);
      return share;
    });
    const settle = () => new Promise((next) => setTimeout(next, 5));
    return { started, shares, ask, settle };
  };

  it("leaves the server its own heap and some to spare, and always fits the largest job", () => {
    expect(childMemoryLimitMb(8192, 4608)).toBe(8192 - 4608 - CHILD_MEMORY.spareMb);
    expect(childMemoryLimitMb(2048, 1024)).toBe(CHILD_MEMORY.leastMb);
    for (const share of Object.values(CHILD_SHARES)) expect(share.mostMb).toBeLessThanOrEqual(CHILD_MEMORY.leastMb);
    expect(VIEW_RENDER_LIMITS.memoryMb).toBeLessThanOrEqual(CHILD_MEMORY.leastMb);
  });

  it("makes work wait while together it would pass the budget, in the order it came", async () => {
    const memory = new ChildMemory(1000);
    const { started, shares, ask, settle } = line(memory);
    for (const [name, mb] of [["a", 600], ["b", 300], ["large", 500], ["small", 50]] as const) void ask(name, job(mb));
    await settle();
    // The small one would fit, but going first again and again would keep the large one waiting for good.
    expect(started).toEqual(["a", "b"]);
    expect(memory.stats()).toEqual({ limitMb: 1000, heldMb: 900, processes: 2, waiting: 2 });
    shares.get("a")!.release();
    await settle();
    expect(started).toEqual(["a", "b", "large", "small"]);
    expect(memory.heldMb).toBe(850);
  });

  it("puts someone's request ahead of background work", async () => {
    const memory = new ChildMemory(1000);
    const { started, shares, ask, settle } = line(memory);
    void ask("running", job(900));
    void ask("background", job(600, { background: true }));
    void ask("person", job(600));
    await settle();
    shares.get("running")!.release();
    await settle();
    expect(started).toEqual(["running", "person"]);
    shares.get("person")!.release();
    await settle();
    expect(started).toEqual(["running", "person", "background"]);
  });

  it("stops background work that someone's request has waited for, and says so without names", async () => {
    const memory = new ChildMemory(1000, 30);
    const { started, shares, ask, settle } = line(memory);
    void ask("background", job(900, { background: true }));
    void ask("person", job(600));
    await settle();
    expect(started).toEqual(["background"]);
    await until(() => shares.get("background")!.stop.aborted);
    shares.get("background")!.release();
    await settle();
    expect(started).toEqual(["background", "person"]);
    expect(logged).toEqual([[expect.stringContaining("background work was stopped for someone's request"), expect.objectContaining({ itsMb: 900, childrenLimitMb: 1000 })]]);
    if (process.platform === "linux") expect(logged[0]![1]).toMatchObject({ freeMb: expect.any(Number) });
  });

  it("waits only briefly for room to grow and still stops a check that outgrows the budget", async () => {
    const memory = new ChildMemory(3072, 30);
    const script = await memory.take(CHILD_SHARES.script);
    const request = job(1024, { background: true, mostMb: 2048, waitForGrowth: true });
    await expect(memory.take({ ...request, waitMs: 30 })).rejects.toThrow(ShortOfMemoryError);
    expect(logged[0]?.[1]).toMatchObject({ neededMb: 2048 });
    const pending = memory.take({ ...request, waitMs: 1000 });
    expect(memory.stats()).toMatchObject({ waiting: 1, heldMb: 1280 });
    const checks = await pending;
    expect(memory.stats()).toMatchObject({ waiting: 0, heldMb: 2304 });
    checks.grown(1792);
    expect(checks.stop.aborted).toBe(false);
    checks.grown(1793);
    expect(checks.stop.aborted).toBe(true);
    expect(script.stop.aborted).toBe(false);
    checks.release();
    script.release();
    expect(memory.heldMb).toBe(0);
  });

  it("refuses in words what waited too long, and lets the next one in", async () => {
    const memory = new ChildMemory(1000);
    const { started, ask, settle } = line(memory);
    void ask("running", job(700));
    const refused = memory.take(job(600, { waitMs: 20 }));
    void ask("small", job(200));
    await expect(refused).rejects.toThrow(ShortOfMemoryError);
    await expect(refused).rejects.toThrow("The server is short of memory for this right now. Try again in a minute.");
    await settle();
    expect(started).toEqual(["running", "small"]);
    expect(logged[0]).toEqual([expect.stringContaining("wasn't started"), expect.objectContaining({ neededMb: 600 })]);
  });

  it("forgets a job nobody waits for any more", async () => {
    const memory = new ChildMemory(1000);
    const { ask, settle } = line(memory);
    void ask("running", job(700));
    await settle();
    const gone = new AbortController();
    const left = memory.take(job(600, { signal: gone.signal }));
    gone.abort();
    await expect(left).rejects.toThrow("Nobody is waiting");
    expect(memory.stats()).toMatchObject({ processes: 1, waiting: 0 });
  });

  it("runs a job larger than the budget alone", async () => {
    const memory = new ChildMemory(1000);
    const { started, shares, ask, settle } = line(memory);
    void ask("running", job(100));
    void ask("huge", job(1500));
    await settle();
    expect(started).toEqual(["running"]);
    shares.get("running")!.release();
    await settle();
    expect(started).toEqual(["running", "huge"]);
  });

  it("stops others when a process grows: idle, then background, then the last started", async () => {
    const memory = new ChildMemory(2000);
    const ended: string[] = [];
    const grows = await memory.take({ startMb: 300, mostMb: 2000 });
    const idle = await memory.take({ startMb: 300, mostMb: 300 });
    idle.idle(300, () => { ended.push("idle"); });
    const background = await memory.take(job(300, { background: true }));
    const last = await memory.take(job(300));
    const script = await memory.take(job(300, { givesWay: "late" }));
    grows.grown(700);
    expect([ended, background.stop.aborted, last.stop.aborted]).toEqual([[], false, false]);
    grows.grown(1000);
    expect([ended, background.stop.aborted, last.stop.aborted]).toEqual([["idle"], false, false]);
    grows.grown(1200);
    expect([background.stop.aborted, last.stop.aborted]).toEqual([true, false]);
    grows.grown(1500);
    expect([last.stop.aborted, script.stop.aborted, grows.stop.aborted]).toEqual([true, false, false]);
  });

  it("counts all a process holds, also past what it said it would take", async () => {
    const memory = new ChildMemory(3072);
    const { started, ask, settle } = line(memory);
    const conversion = await memory.take(CHILD_SHARES.ifcConversion);
    conversion.grown(2560);
    void ask("plan", CHILD_SHARES.linkedPlan);
    await settle();
    expect(memory.heldMb).toBe(2560);
    expect(started).toEqual([]);
    conversion.release();
    await settle();
    expect(started).toEqual(["plan"]);
  });

  it("counts a stopped process until it has ended, and stops no more than one shortage takes", async () => {
    const memory = new ChildMemory(1000, 10);
    const { started, shares, ask, settle } = line(memory);
    void ask("small", job(300, { background: true }));
    void ask("large", job(700, { background: true }));
    void ask("person", job(600));
    await settle();
    const large = shares.get("large")!;
    await until(() => large.stop.aborted);
    // Long enough to ask for more, if it would.
    await new Promise((next) => setTimeout(next, 50));
    expect(started).toEqual(["small", "large"]);
    expect(memory.stats()).toMatchObject({ heldMb: 1000, processes: 2, waiting: 1 });
    expect(shares.get("small")!.stop.aborted).toBe(false);
    large.release();
    await settle();
    expect(started).toEqual(["small", "large", "person"]);

    // The same for one that is only kept warm.
    const warm = shares.get("person")!;
    let ended = 0;
    warm.idle(600, () => { ended += 1; });
    void ask("next", job(500));
    await settle();
    expect([ended, started.length, memory.heldMb]).toEqual([1, 3, 900]);
    warm.release();
    await settle();
    expect(started.at(-1)).toBe("next");
  });

  it("stops anything shorter before an IFC conversion, whichever grew and whichever started last", async () => {
    const picture = { startMb: VIEW_RENDER_LIMITS.pictureMb, mostMb: VIEW_RENDER_LIMITS.memoryMb };
    for (const first of ["picture", "conversion"]) {
      const memory = new ChildMemory(3072);
      const { shares, ask } = line(memory);
      const asks = { picture, conversion: CHILD_SHARES.ifcConversion };
      await ask(first, first === "picture" ? picture : asks.conversion);
      await ask(first === "picture" ? "conversion" : "picture", first === "picture" ? asks.conversion : picture);
      const conversion = shares.get("conversion")!, drawing = shares.get("picture")!;
      conversion.grown(2304);
      expect([drawing.stop.aborted, conversion.stop.aborted]).toEqual([true, false]);
      drawing.release();
      const plan = await memory.take(CHILD_SHARES.linkedPlan);
      plan.grown(1000);
      expect([plan.stop.aborted, conversion.stop.aborted]).toEqual([true, false]);
      plan.release();
      conversion.release();
    }
    const memory = new ChildMemory(3072);
    const conversion = await memory.take(CHILD_SHARES.ifcConversion);
    const script = await memory.take(CHILD_SHARES.script);
    conversion.grown(2304);
    expect([script.stop.aborted, conversion.stop.aborted]).toEqual([true, false]);
    script.release();
    // Nothing else is left to stop, so its own size never stops it.
    conversion.grown(4000);
    expect(conversion.stop.aborted).toBe(false);
  });

  it("follows what a script's box holds, and stops it before a conversion when it passes its share", async () => {
    const memory = new ChildMemory(CHILD_MEMORY.leastMb);
    const { started, ask, settle } = line(memory);
    const conversion = await memory.take(CHILD_SHARES.ifcConversion);
    const script = await memory.take(CHILD_SHARES.script);
    let holds = 900;
    const unwatch = script.watch(1, () => holds);
    void ask("plan", CHILD_SHARES.linkedPlan);
    await new Promise((next) => setTimeout(next, 300));
    expect([memory.heldMb, script.stop.aborted]).toEqual([2304, false]);
    holds = 1536;
    await until(() => script.stop.aborted);
    // Until the box is gone, all of it counts and nothing new starts on it.
    expect([memory.heldMb, conversion.stop.aborted, started.length]).toEqual([2560, false, 0]);
    unwatch();
    script.release();
    await settle();
    expect([memory.heldMb, started]).toEqual([1792, ["plan"]]);
  });

  (process.platform === "linux" ? it : it.skip)("counts the worker when the system won't list its children", () => {
    const list = jest.spyOn(fs, "readdirSync").mockImplementationOnce(() => { throw new Error("Cannot list processes"); });
    try {
      expect(residentTreeMb(process.pid)).toBeGreaterThan(0);
      expect(list).toHaveBeenCalledWith("/proc");
    } finally {
      list.mockRestore();
    }
  });

  (process.platform === "linux" ? it : it.skip)("measures a process with every process it started", async () => {
    const holding = 'const held = Buffer.alloc(150 * 1048576, 1); console.log("ready"); setInterval(() => held.length, 1000);';
    const child = spawn(process.execPath, ["-e", `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(holding)}], { stdio: "inherit" }); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"], detached: true });
    try {
      await new Promise((ready) => child.stdout.once("data", ready));
      expect(residentTreeMb(child.pid)! - residentMb(child.pid)!).toBeGreaterThan(150);
      expect(residentTreeMb(undefined)).toBeNull();
    } finally {
      process.kill(-child.pid!, "SIGKILL");
    }
  });

  it("runs an IFC conversion and a script alone on the smallest budget, and starts both together", async () => {
    const memory = new ChildMemory(CHILD_MEMORY.leastMb);
    const conversion = await memory.take(CHILD_SHARES.ifcConversion);
    const script = await memory.take(CHILD_SHARES.script);
    expect(memory.stats()).toMatchObject({ processes: 2, waiting: 0 });
    script.release();
    conversion.grown(CHILD_SHARES.ifcConversion.mostMb);
    expect(conversion.stop.aborted).toBe(false);
  });
});

describe("processes that together would pass it", () => {
  const children: ChildProcess[] = [];
  const pools: ViewRenderers[] = [];
  afterEach(() => {
    for (const p of pools.splice(0)) p.close();
    for (const c of children.splice(0)) c.kill("SIGKILL");
  });

  it("run a few at a time and all finish", async () => {
    const memory = new ChildMemory(1000);
    let most = 0;
    const watch = setInterval(() => { most = Math.max(most, memory.stats().processes); }, 2);
    try {
      const answers = await Promise.all(Array.from({ length: 5 }, (_, i) =>
        execNodeWithin(job(400), ["-e", `setTimeout(() => console.log(${i}), 60)`], { timeout: 20_000 }, memory)));
      expect(answers.map(({ stdout }) => stdout.trim())).toEqual(["0", "1", "2", "3", "4"]);
      expect(most).toBe(2);
      expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0, waiting: 0 });
    } finally {
      clearInterval(watch);
    }
  });

  it("end for others with the same words, and give their share back when they fail", async () => {
    const memory = new ChildMemory(1000, 20);
    const background = execNodeWithin(job(800, { background: true }), ["-e", "setInterval(() => {}, 1000)"], {}, memory);
    const person = execNodeWithin(job(700), ["-e", "console.log('drawn')"], {}, memory);
    const seen = background.catch(() => ({ held: memory.heldMb, processes: memory.stats().processes }));
    await expect(background).rejects.toThrow(ShortOfMemoryError);
    // The answer doesn't wait for the process to be gone, but its memory still counts.
    expect(await seen).toEqual({ held: 800, processes: 1 });
    expect((await person).stdout.trim()).toBe("drawn");
    await expect(execNodeWithin(job(800), ["-e", "process.exit(3)"], {}, memory)).rejects.toMatchObject({ code: 3 });
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0 });
  });

  it("give their share back when the system won't start them", async () => {
    const memory = new ChildMemory(1000);
    // Node refuses this folder at once, as it does when there is no memory for a new process.
    await expect(execNodeWithin(job(800), ["-e", ""], { cwd: "no\0folder" }, memory)).rejects.toThrow("null bytes");
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0 });
    expect((await execNodeWithin(job(800), ["-e", "console.log('drawn')"], {}, memory)).stdout.trim()).toBe("drawn");
  });

  it("end with the caller, waiting or running", async () => {
    const memory = new ChildMemory(1000);
    const gone = new AbortController();
    const running = execNodeWithin(job(800, { signal: gone.signal }), ["-e", "setInterval(() => {}, 1000)"], {}, memory);
    const waiting = execNodeWithin(job(800, { signal: gone.signal }), ["-e", ""], {}, memory);
    const ended = Promise.all([expect(running).rejects.toThrow("aborted"), expect(waiting).rejects.toThrow("Nobody is waiting")]);
    await until(() => memory.stats().processes === 1);
    gone.abort();
    await ended;
    await until(() => memory.stats().processes === 0);
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0, waiting: 0 });
  });

  const small: ModelState = starterModel("child-memory");
  /** Renderers that answer each picture after `ms`. */
  const pool = (memory: ChildMemory, ms: number, limits: ConstructorParameters<typeof ViewRenderers>[0] = {}, refusals: Error[] = []) => {
    const made = new ViewRenderers({ timeoutMs: 15_000, ...limits }, () => {
      const refusal = refusals.shift();
      if (refusal) throw refusal;
      const child = spawn(process.execPath, ["-e", `
        const image = { kind: "view", targetId: "a", label: "a", width: 1, height: 1, png: Buffer.from("png") };
        process.on("message", (m) => { if (m.draw) setTimeout(() => process.send({ image, index: 0 }, () => process.send({ done: true })), ${ms}); });
        process.on("disconnect", () => process.exit(0));
      `], { stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
      children.push(child);
      return child;
    }, () => null, memory);
    pools.push(made);
    return made;
  };
  const picture = [{ kind: "view" as const, targetId: "a", label: "a", maxPx: 100 }];

  it("draw pictures in turn when only one fits, and keep a warm renderer only until the memory is needed", async () => {
    const memory = new ChildMemory(VIEW_RENDER_LIMITS.pictureMb + 100);
    const renderers = pool(memory, 50);
    const both = Promise.all([renderers.render(small, picture), renderers.render(small, picture)]);
    // Both have a turn to draw, and the second still waits for its memory.
    await until(() => children.length === 1);
    expect(renderers.stats().running).toBe(2);
    expect(memory.stats()).toMatchObject({ processes: 1, waiting: 1 });
    expect((await both).map((images) => images.length)).toEqual([1, 1]);
    expect(renderers.stats()).toMatchObject({ running: 0, waiting: 0 });
    expect(renderers.stats().idle).toBeGreaterThan(0);
    await expect(renderers.render(small, picture)).resolves.toHaveLength(1);

    const other = await memory.take(job(1100));
    expect(renderers.stats().idle).toBe(0);
    // It got its share only once the warm one had really ended.
    expect(children.map((child) => child.signalCode)).toEqual(children.map(() => "SIGKILL"));
    other.release();
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0 });
  });

  it("give a picture's share back when the system won't start its process, and draw the next one", async () => {
    const memory = new ChildMemory(VIEW_RENDER_LIMITS.pictureMb + 100);
    const errors: (Error & { code?: string })[] = [Object.assign(new Error("spawn ENOMEM"), { code: "ENOMEM" }), new Error("no such thing")];
    const renderers = pool(memory, 0, {}, errors);
    await expect(renderers.image(small, {} as never, { categories: builtinCategoryRegistry() })).rejects.toThrow("The server is short of memory for this right now. Try again in a minute.");
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0 });
    await expect(renderers.image(small, {} as never, { categories: builtinCategoryRegistry() })).rejects.toThrow("no such thing");
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0 });
    await expect(renderers.render(small, picture)).resolves.toHaveLength(1);
  });

  it("refuse a picture that found no room in its time, in words", async () => {
    const memory = new ChildMemory(1000);
    const held = await memory.take(job(900));
    const notes: string[] = [];
    await pool(memory, 0, { timeoutMs: 200 }).render(small, picture, { onNote: (words) => notes.push(words) }).then(
      (images) => expect(images).toEqual([]), (err: Error) => notes.push(err.message));
    expect(notes.join(" ")).toContain("The server is short of memory for this right now. Try again in a minute.");
    expect(children).toHaveLength(0);
    held.release();
    expect(memory.stats()).toMatchObject({ processes: 0, waiting: 0 });
  });

  it("leaves room for large branch checks to grow before starting them beside another job", async () => {
    const { smallCheckIds, smallCheckMb, smallCheckSheets, memoryMb, spareMb } = VIEW_RENDER_LIMITS;
    const sheets = Array.from({ length: smallCheckSheets + 1 }, (_, i) => ({ version: 1, id: `sheet-${i}`, kind: "sheet", number: `A-${i}`, title: "Plan", viewIds: [], props: {} }));
    const drawn = { ...small, elements: { ...small.elements, ...Object.fromEntries(sheets.map(s => [s.id, s])) } } as unknown as ModelState;
    const ids = Array.from({ length: smallCheckIds + 1 }, (_, i) => `change-${i}`);
    const memory = new ChildMemory(3072);
    const startCharges: number[] = [];
    const checks = new ViewRenderers({ checkTimeoutMs: 15_000 }, () => {
      startCharges.push(memory.heldMb);
      throw new Error("reached worker start");
    }, () => memoryMb + spareMb, memory);
    pools.push(checks);
    // At 1,792 MB free in the child budget, a small check fits. A large one
    // would be stopped for its own growth past 1,792 MB beside the same script.
    const script = await memory.take(CHILD_SHARES.script);
    const start = (changedIds: string[]) => expect(checks.proposalChecks(drawn, { changedIds })).rejects.toThrow("reached worker start");
    await start(ids.slice(1));
    expect(startCharges).toEqual([CHILD_SHARES.script.startMb + smallCheckMb]);
    script.release();
    for (const changed of [ids, sheets.map(s => s.id)]) {
      const other = await memory.take(CHILD_SHARES.script);
      const pending = start(changed);
      await until(() => memory.stats().waiting === 1 || startCharges.length > 1);
      expect(memory.stats()).toMatchObject({ waiting: 1, heldMb: CHILD_SHARES.script.startMb });
      // A new foreground request still goes first. Leave exactly 2,048 MB free.
      const picture = await memory.take(job(1024));
      other.release();
      await pending;
      expect(startCharges.pop()).toBe(1024 + smallCheckMb);
      picture.release();
      expect(memory.stats()).toMatchObject({ waiting: 0, heldMb: 0 });
    }

    const blocker = await memory.take(CHILD_SHARES.script);
    const stop = new AbortController();
    const stopped = expect(checks.proposalChecks(drawn, { changedIds: ids }, { signal: stop.signal })).rejects.toThrow("The checks were stopped");
    await until(() => memory.stats().waiting === 1);
    // A foreground set requested after two checks gets the next print slot.
    const queued = start(ids);
    const digests = checks.sheetDigests(drawn, { sheetIds: ["sheet-0"] } as unknown as Parameters<ViewRenderers["sheetDigests"]>[1], {} as Parameters<ViewRenderers["sheetDigests"]>[2]);
    const foreground = expect(digests).rejects.toThrow("reached worker start");
    expect(checks.stats().waiting).toBe(2);
    stop.abort();
    await stopped;
    await foreground;
    expect(startCharges.pop()).toBe(CHILD_SHARES.script.startMb + VIEW_RENDER_LIMITS.printMb);
    blocker.release();
    await queued;
    expect(startCharges.pop()).toBe(smallCheckMb);
    expect(checks.stats()).toMatchObject({ running: 0, waiting: 0 });
    expect(memory.stats()).toMatchObject({ heldMb: 0, waiting: 0, processes: 0 });
  });

  it("read the free memory for a branch's checks after they waited, not before", async () => {
    const memory = new ChildMemory(4000);
    const held = await memory.take(job(3900));
    let free = 9000;
    let started = 0;
    const checks = new ViewRenderers({ checkTimeoutMs: 15_000 }, () => { started += 1; throw new Error("started"); }, () => free, memory);
    pools.push(checks);
    const run = checks.proposalChecks(small, { changedIds: ["level-1"] });
    const refused = expect(run).rejects.toThrow(ShortOfMemoryError);
    await until(() => memory.stats().waiting === 1);
    free = 100;
    held.release();
    await refused;
    expect(started).toBe(0);
    expect(memory.stats()).toMatchObject({ heldMb: 0, processes: 0, waiting: 0 });
    expect(logged.map(([said]) => said)).toEqual(["[mutinybim] short of memory: a branch's checks weren't started"]);
  });

  it("log which way a branch's checks ran short of memory", async () => {
    const run = async (then: string, free: () => number | null) => {
      const checks = new ViewRenderers({ checkTimeoutMs: 15_000 }, () => {
        const child = spawn(process.execPath, ["-e", `process.on("message", (m) => { if (m.draw) { ${then} } }); process.on("disconnect", () => process.exit(0));`],
          { stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced" });
        children.push(child);
        return child;
      }, free, new ChildMemory(4000));
      pools.push(checks);
      await expect(checks.proposalChecks(small, { changedIds: ["level-1"] })).rejects.toThrow(ShortOfMemoryError);
    };
    await run("", () => 100);
    let asked = 0;
    // Enough when they ask and when they start, and then no more.
    await run("", () => (asked++ < 2 ? 9000 : 100));
    await run('process.kill(process.pid, "SIGKILL")', () => null);
    expect(logged.map(([line]) => line)).toEqual([
      "[mutinybim] short of memory: a branch's checks weren't started",
      "[mutinybim] short of memory: a branch's checks were stopped while they ran",
      "[mutinybim] short of memory: the system ended a branch's checks",
    ]);
    expect(JSON.stringify(logged)).not.toContain("child-memory");
  });
});
