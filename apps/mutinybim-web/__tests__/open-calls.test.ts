/** @jest-environment node */
import { createServer, type Server, type ServerResponse } from "node:http";
import { OpenCalls, unansweredWords } from "../src/open-calls";

/** #387: what a client reads when its answer can't be given, over a real connection. */
let calls: OpenCalls;
let server: Server;
let base = "";
let arrived: ServerResponse[] = [];
const owner = {};
let logged: jest.SpyInstance;

beforeEach(async () => {
  logged = jest.spyOn(console, "error").mockImplementation(() => {});
  calls = new OpenCalls();
  arrived = [];
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += String(chunk)));
    req.on("end", () => {
      calls.open(res, JSON.parse(raw));
      arrived.push(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  base = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  logged.mockRestore();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const tool = (id: number | string, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { secret: "do not log" } } });

/** Sends `body`; `stream` starts the event stream first, as a tool server does. */
async function send(body: unknown, stream = true): Promise<{ readonly res: ServerResponse; readonly reply: Promise<Response> }> {
  const count = arrived.length;
  const reply = fetch(base, { method: "POST", body: JSON.stringify(body) });
  while (arrived.length === count) await new Promise((resolve) => setTimeout(resolve, 5));
  const res = arrived[count];
  if (!res) throw new Error("nothing arrived");
  if (stream) {
    expect(calls.handOver(res, owner)).toBe(true);
    res.setHeader("content-type", "text/event-stream");
    res.flushHeaders();
  }
  return { res, reply };
}

const events = async (reply: Promise<Response>): Promise<unknown[]> =>
  (await (await reply).text()).split("\n\n").filter(Boolean).map((event) => JSON.parse(event.replace(/^event: message\ndata: /, "")) as unknown);

it("answers every unanswered call of a started stream, each under its own id, and logs no arguments", async () => {
  const { res, reply } = await send([tool(1, "bim_apply_output"), tool("two", "bim_query_elements"), { jsonrpc: "2.0", id: 3, method: "tools/list" }, tool(4, "made-up <b>")]);
  calls.settle(owner, 4);
  calls.finish(res);
  expect(await events(reply)).toEqual([
    { jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: expect.stringContaining("may or may not have saved") }] } },
    { jsonrpc: "2.0", id: "two", result: { isError: true, content: [{ type: "text", text: expect.stringContaining("only reads, so nothing changed") }] } },
    { jsonrpc: "2.0", id: 3, error: { code: -32000, message: expect.stringContaining("Send it again") } },
  ]);
  expect(JSON.stringify(logged.mock.calls)).not.toContain("do not log");
  expect(JSON.stringify(logged.mock.calls)).toContain("bim_apply_output");
});

it("adds nothing to a call that was answered", async () => {
  const { res, reply } = await send(tool(1, "bim_run_script"));
  calls.settle({}, 1);
  calls.settle(owner, 1);
  res.write("event: message\ndata: {\"done\":true}\n\n");
  calls.finish(res);
  expect(await events(reply)).toEqual([{ done: true }]);
  expect(logged).not.toHaveBeenCalled();
});

it("says a call that hadn't started didn't run, and then never lets it run", async () => {
  const { res, reply } = await send(tool(7, "bim_apply_output"), false);
  await calls.restart(10, 1_000);
  const response = await reply;
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id: 7, result: { isError: true, content: [{ text: expect.stringContaining("It hadn't started, so nothing changed. Send it again.") }] } });
  expect(calls.handOver(res, owner)).toBe(false);
});

it("does not start a save whose body finishes arriving after the restart drain", async () => {
  await calls.restart(0, 1_000);
  const { res, reply } = await send(tool(8, "bim_apply_output"), false);
  const started = calls.handOver(res, owner);
  if (started) calls.finish(res);
  const answer: unknown = await (await reply).json();
  expect(started).toBe(false);
  expect(answer).toMatchObject({ id: 8, result: { isError: true, content: [{ text: expect.stringContaining("It hadn't started") }] } });
});

it("declines an unstarted request during the restart grace period", async () => {
  const { res, reply } = await send(tool(18, "bim_apply_output"), false);
  const stopping = calls.restart(50, 500);
  const handed = calls.handOver(res, owner);
  await stopping;
  expect(handed).toBe(false);
  expect(await (await reply).json()).toMatchObject({ id: 18, result: { isError: true, content: [{ text: expect.stringContaining("hadn't started") }] } });
});

it("waits a bounded time for calls about to end, and no longer than they take", async () => {
  const quick = await send(tool(1, "bim_run_script"));
  const stuck = await send(tool(2, "bim_run_script"));
  const started = Date.now();
  const restarted = calls.restart(300, 1_000);
  setTimeout(() => { calls.settle(owner, 1); quick.res.end("event: message\ndata: {\"id\":1}\n\n"); }, 50);
  await restarted;
  expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  expect(await events(quick.reply)).toEqual([{ id: 1 }]);
  expect(await events(stuck.reply)).toMatchObject([{ id: 2, result: { isError: true } }]);
  const none = Date.now();
  await calls.restart(5_000, 5_000);
  expect(Date.now() - none).toBeLessThan(1_000);
});

it("lets an answer that has started leave whole", async () => {
  const { res, reply } = await send(tool(1, "bim_run_script"));
  calls.settle(owner, 1);
  res.write("event: message\ndata: {\"id\":1,");
  const restarted = calls.restart(50, 5_000);
  setTimeout(() => { res.write("\"whole\":true}\n\n"); calls.finish(res); }, 150);
  await restarted;
  server.closeAllConnections();
  expect(await events(reply)).toEqual([{ id: 1, whole: true }]);
});

it("forgets a call whose client went away", async () => {
  const gone = new AbortController();
  const reply = fetch(base, { method: "POST", body: JSON.stringify(tool(1, "bim_run_script")), signal: gone.signal }).catch(() => "gone");
  while (arrived.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  gone.abort();
  expect(await reply).toBe("gone");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const response = arrived[0];
  if (!response) throw new Error("no response");
  expect(calls.handOver(response, owner)).toBe(false);
  await calls.restart(5_000, 5_000);
  expect(logged).not.toHaveBeenCalled();
});

it("claims nothing it can't know about a tool that can change the model", () => {
  for (const name of ["bim_create_level", "not-a-tool"]) expect(unansweredWords(name, "closed", "abc")).toMatch(/Whether it changed anything isn't known here\. Read the model back/);
});
