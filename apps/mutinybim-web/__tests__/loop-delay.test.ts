/** @jest-environment node */
import { constants } from "node:perf_hooks";
import { onTimedWork, timedSteps, timedWork } from "@permitzip/bim-kernel";
import { messagesNamed, startRequest, startToolCall, watchLoopDelay } from "../src/loop-delay";

type Seen = (list: { getEntries(): readonly object[] }) => void;
let seen: Seen = () => {};
let watchingMemory = 0;
jest.mock("node:perf_hooks", () => ({
  ...jest.requireActual<object>("node:perf_hooks"),
  PerformanceObserver: class {
    constructor(callback: Seen) { seen = callback; }
    observe() { watchingMemory += 1; }
    disconnect() { watchingMemory -= 1; }
  },
}));

let clock = 0;
let warn: jest.SpyInstance;
let stop: () => void;
const tick = (elapsed: number) => {
  clock += elapsed;
  // The line is written two turns after the tick, and a turn is 1 ms on this clock.
  jest.advanceTimersByTime(1002);
};
const handledBy = (handled: Promise<void>) => messagesNamed({ receive: (_raw: string) => handled });
const last = () => warn.mock.calls.at(-1)?.[1] as { work: string; memory: string; unnamedMs: number; doing: string; doingCount: number };

beforeEach(() => {
  clock = 0;
  jest.useFakeTimers({ doNotFake: ["performance"] });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(performance, "now").mockImplementation(() => clock);
  stop = watchLoopDelay();
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("warns on late ticks without accumulating drift or logging request data", () => {
  tick(1000);
  tick(2999);
  tick(2999);
  expect(warn).not.toHaveBeenCalled();
  tick(6200);
  expect(warn.mock.calls).toEqual([["[mutinybim-web] event loop delayed", {
    delayMs: 5200, elapsedMs: 6200, cpuMs: expect.any(Number),
    rssMiB: expect.any(Number), heapUsedMiB: expect.any(Number), heapBeforeMiB: expect.any(Number),
    work: "none timed", unnamedMs: 6200, doing: "nothing", doingCount: 0, memory: "none",
  }]]);
  tick(1000);
  expect(warn).toHaveBeenCalledTimes(1);
  tick(3000);
  expect(warn).toHaveBeenCalledTimes(2);
  stop();
  tick(8000);
  expect(warn).toHaveBeenCalledTimes(2);
});

it("names the work that held it up, each piece by its own time", () => {
  tick(1000);
  timedWork("index a model for checks", 8000, () => {
    clock += 500;
    timedWork("part solids for clashes", undefined, () => { clock += 3000; });
  });
  function* checks() { clock += 200; yield; clock += 300; return 1; }
  const steps = timedSteps("rule part-clearance", undefined, checks());
  while (!steps.next().done);
  tick(100);
  expect(last()).toMatchObject({
    work: "part solids for clashes: 3000 ms; index a model for checks: 500 ms, 8000 records; rule part-clearance: 500 ms in 2, longest 300",
    unnamedMs: 100,
  });
  // The next late tick starts afresh.
  tick(4000);
  expect(last()).toMatchObject({ work: "none timed", unnamedMs: 4000 });
});

it("says how long freeing memory took, though it is reported late", () => {
  const { NODE_PERFORMANCE_GC_MAJOR: full, NODE_PERFORMANCE_GC_MINOR: small, NODE_PERFORMANCE_GC_INCREMENTAL: marking } = constants;
  const collected = (kind: number, startTime: number, duration: number) => seen({ getEntries: () => [{ startTime, duration, detail: { kind } }] });
  collected(full, 0, 900);
  tick(1000);
  collected(marking, 2000, 30);
  collected(small, 2100, 40);
  collected(small, 2200, 10);
  // Reported just after the late tick.
  setTimeout(() => collected(full, 7900, 50), 999);
  tick(7000);
  expect(last()).toMatchObject({ memory: "full collection: 5950 ms; small collections: 50 ms in 2, longest 40", unnamedMs: 7000 });
  collected(marking, 9000, 30);
  tick(3000);
  expect(last().memory).toBe("full collection not finished: 2000 ms");
  tick(1000);
  collected(full, 12_500, 100);
  tick(3000);
  expect(last().memory).toBe("full collection: 3600 ms");
  tick(3000);
  expect(last().memory).toBe("none");
});

it("passes a failure on, and still counts its time", () => {
  expect(() => timedWork("model checks", undefined, () => { clock += 3000; throw new Error("no"); })).toThrow("no");
  tick(0);
  expect(last().work).toBe("model checks: 3000 ms");
});

it("names the requests, tools and messages under way, and those that ended in the delay", async () => {
  const called = startToolCall({ method: "tools/call", params: { name: "bim_run_script" } });
  tick(1000);
  const answered = startRequest({ method: "GET", url: "/api/hosted/approvals/waiting?token=secret" });
  const reply = Promise.withResolvers<void>();
  const received = handledBy(reply.promise).receive('{"type":"hello","modelId":"private-model"}');
  clock += 3000;
  answered();
  tick(500);
  expect(last()).toMatchObject({ doing: "model message hello 3.5 s; GET /api 3.5 s; tool bim_run_script 4.5 s", doingCount: 3 });
  reply.resolve();
  await received;
  tick(1000);
  tick(3000);
  expect(last().doing).toBe("tool bim_run_script 8.5 s");
  called();
});

it.each<[string, () => unknown]>([
  ["GET /other", () => startRequest({ method: "GET", url: "/secret-token/x" })],
  ["other /api", () => startRequest({ method: "PRIVATE", url: "/api" })],
  ["nothing", () => startRequest({ method: "GET", url: "/mcp" })],
  ["tool other", () => startToolCall({ method: "tools/call", params: { name: "person@example.test" } })],
  ["tool other", () => startToolCall({ method: "tools/call", params: { name: "bim_private_project" } })],
  ["tool server other", () => startToolCall({ method: "private/project" })],
  ["tool server other", () => startToolCall({ method: "notifications/private_project" })],
  ["tool server message", () => startToolCall(null)],
  ["model message other", () => handledBy(Promise.resolve()).receive('{"modelId":"private-model"}')],
  ["model message other", () => handledBy(Promise.resolve()).receive('{"type":"private_project"}')],
])("never logs a name that came from outside, however well it is spelled: %s", (logged, start) => {
  start();
  tick(5000);
  expect(last().doing.replace(/ [\d.]+ s$/, "")).toBe(logged);
});

it("knows the names the code lists itself", () => {
  startRequest({ method: "DELETE", url: "/m/some-model" });
  startToolCall({ method: "notifications/initialized" });
  startToolCall({ method: "tools/call", params: { name: "bim_enable_pack" } });
  startToolCall({ method: "tools/call", params: { name: "bim_schedule_fields" } });
  void handledBy(Promise.resolve()).receive('{"type":"heartbeat","lastRevision":4}');
  tick(4000);
  expect(last().doing.replace(/ [\d.]+ s/g, "").split("; ").sort()).toEqual([
    "DELETE /m", "model message heartbeat", "tool bim_enable_pack", "tool bim_schedule_fields", "tool server notifications/initialized",
  ]);
});

it("collects nothing while nobody watches", () => {
  const answered = startRequest({ method: "GET", url: "/api" });
  stop();
  expect(watchingMemory).toBe(0);
  answered();
  startRequest({ method: "GET", url: "/api" })();
  startToolCall({ method: "tools/list" });
  timedWork("model checks", undefined, () => { clock += 900; });
  stop = watchLoopDelay();
  tick(5000);
  expect(last()).toMatchObject({ work: "none timed", doing: "nothing", doingCount: 0 });
});

it("counts once after a stop and a start, and an old stop leaves the new watch alone", () => {
  const first = stop;
  first();
  watchLoopDelay();
  // A second watch takes over from one still running.
  stop = watchLoopDelay();
  first();
  expect(watchingMemory).toBe(1);
  startRequest({ method: "GET", url: "/api" })();
  timedWork("model checks", undefined, () => { clock += 500; });
  tick(4000);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(last()).toMatchObject({ work: "model checks: 500 ms", doingCount: 1 });
});

it("writes nothing once stopped, not even a line already begun", () => {
  clock += 5000;
  jest.advanceTimersByTime(1000);
  stop();
  jest.advanceTimersByTime(10);
  expect(warn).not.toHaveBeenCalled();
});

it("keeps each piece's own time right when the listener changes inside one", () => {
  const first: string[] = [];
  const second: string[] = [];
  const heard = (to: string[]) => onTimedWork(({ what, ms }) => { to.push(`${what} ${ms}`); });
  const spend = (what: string, ms: number, inner = () => {}) => timedWork(what, undefined, () => { clock += ms; inner(); });
  const end = heard(first);
  spend("outer", 100, () => {
    spend("before", 10);
    end();
    spend("nobody listens", 20);
    heard(second);
    spend("after", 30);
  });
  spend("next", 40, () => spend("in it", 5));
  onTimedWork(() => {})();
  // The outer piece ran under two listeners, so neither hears a time that would be wrong.
  expect({ first, second }).toEqual({ first: ["before 10"], second: ["after 30", "in it 5", "next 40"] });
});
