/**
 * @jest-environment node
 *
 * The hosted server answers each tool call on an event stream of its own.
 * When that stream ends before the answer, the call fails at once as a closed
 * connection and is never sent again. Each test talks to a real loopback server.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { runMutiny, type MutinyIo } from "../src/cli";

interface Call { readonly id: number; readonly name: string; readonly res: ServerResponse }
interface Behavior {
  readonly scope?: string;
  /** Answers one tool call. Its event stream's headers are already sent. */
  readonly call: (call: Call) => void;
  /** Answers a GET for server messages. Refused with 405 when absent. */
  readonly listen?: (req: IncomingMessage, res: ServerResponse) => void;
}

const event = (message: unknown) => `event: message\ndata: ${JSON.stringify(message)}\n\n`;
const answer = (id: number, body: unknown) => event({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
const openStream = (res: ServerResponse) => res.writeHead(200, { "content-type": "text/event-stream" }).write(": open\n\n");

/** Runs one real command against a loopback server, and lists the tool calls and session ends it received. */
async function against({ scope = "cli:read", call, listen }: Behavior, ...argv: string[]) {
  const calls: string[] = [];
  let ended = 0;
  const server = createServer((req, res) => {
    const reply = (body?: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json", "mcp-session-id": "s1" }).end(body === undefined ? "" : JSON.stringify(body));
    if (req.url === "/cli/account") return reply({ name: "Tester", scope, project_id: "hosted", models: [] });
    if (req.method === "DELETE") return (ended++, reply());
    if (req.method === "GET") return listen ? listen(req, res) : reply(undefined, 405);
    let text = "";
    req.on("data", (part: Buffer) => { text += part.toString(); }).on("end", () => {
      const { id, method, params } = JSON.parse(text) as { id?: number; method: string; params: { protocolVersion?: string; name: string } };
      if (id === undefined) return reply(undefined, 202);
      if (method === "initialize") return reply({ jsonrpc: "2.0", id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });
      calls.push(params.name);
      openStream(res);
      call({ id, name: params.name, res });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const out: string[] = [], err: string[] = [];
  const unused = () => Promise.reject(new Error("not used here"));
  const io: MutinyIo = {
    repoRoot: path.resolve(__dirname, "../../.."), readFile: unused, writeFile: unused,
    readFileIfExists: async () => new TextEncoder().encode("export default {};"),
    stdout: (t) => out.push(t), stderr: (t) => err.push(t),
  };
  jest.replaceProperty(process, "env", { ...process.env, MUTINYBIM_SERVER: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, MUTINYBIM_TOKEN: "fixture" });
  jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const code = await runMutiny(argv, io);
    return { code, out: out.join("\n"), err: err.join("\n"), calls, ended };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const INFO = ["info", "--model", "office"];
const closed = {
  code: 1, out: "", ended: 1, calls: ["bim_model_summary"],
  err: expect.stringContaining("the connection closed before the server answered (tool error -32000)"),
};

it.each<[string, (call: Call) => void]>([
  ["is cut", ({ res }) => void setTimeout(() => res.destroy(), 50)],
  ["ends cleanly", ({ res }) => void res.end()],
  ["is cut partway through its answer", ({ id, res }) => void res.write(answer(id, { revision: 7 }).slice(0, -12), () => res.destroy())],
  ["ends before the answer event's blank line", ({ id, res }) => void res.end(answer(id, { revision: 7 }).slice(0, -1))],
  ["ends after a different event type with the same data", ({ id, res }) => void res.end(answer(id, { revision: 7 }).replace("event: message", "event: debug"))],
  ["ends after a message that isn't the answer", ({ res }) => void res.end(event({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }))],
])("a call fails once, as a closed connection, when its answer stream %s", async (_how, call) => {
  expect(await against({ call }, ...INFO)).toMatchObject(closed);
});

it("reads an answer that arrives in pieces, after other messages, while the server's own message stream closes", async () => {
  let listened = 0;
  const result = await against({
    listen: (_req, res) => { listened++; openStream(res); setTimeout(() => res.destroy(), 20); },
    call: ({ id, res }) => {
      res.write(event({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "é" } }));
      const bytes = Buffer.from(answer(id, { name: "Café", revision: 7 }));
      const half = bytes.indexOf("é") + 1; // Inside the two bytes of "é".
      setTimeout(() => res.write(bytes.subarray(0, half)), 150);
      setTimeout(() => res.end(bytes.subarray(half)), 200);
    },
  }, ...INFO);
  expect(result).toMatchObject({ code: 0, err: "", calls: ["bim_model_summary"] });
  expect(JSON.parse(result.out)).toEqual({ name: "Café", revision: 7 });
  expect(listened).toBeGreaterThan(0);
});

it("leaves a stream that can be resumed to the tool client, which reads the answer without sending the call again", async () => {
  let waiting = 0;
  const result = await against({
    listen: (req, res) => {
      if (req.headers["last-event-id"] !== "e1") return void res.writeHead(405).end();
      openStream(res);
      res.end(answer(waiting, { revision: 7 }));
    },
    call: ({ id, res }) => { waiting = id; res.end("id: e1\nretry: 10\ndata: \n\n"); },
  }, ...INFO);
  expect(result).toMatchObject({ code: 0, err: "", calls: ["bim_model_summary"] });
  expect(JSON.parse(result.out)).toEqual({ revision: 7 });
});

it.each([["the first apply", 0], ["a later look at a pending apply", 1]])("a save whose answer is lost on %s is unconfirmed, not refused, and isn't sent again", async (_when, pendings) => {
  let applies = 0;
  const result = await against({
    scope: "cli:member:office",
    call: ({ id, name, res }) => {
      if (name === "bim_check_output") return void res.end(answer(id, { findings: [] }));
      if (name === "bim_run_script") return void res.end(answer(id, { status: "previewed", branch: null, apply_with: { args: { model_id: "office", output_hash: "h" } } }));
      if (applies++ < pendings) return void res.end(answer(id, { status: "pending", apply_id: "apply_1" }));
      setTimeout(() => res.destroy(), 50);
    },
  }, "run", "edit.ts", "--main", "--model", "office", "--apply");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toEqual({
    status: "pending", ...(pendings ? { apply_id: "apply_1" } : {}),
    message: "The save could not be confirmed. Check the model and approvals before trying again.",
  });
  expect(result.err).not.toMatch(/refused|failed/);
  expect(result.calls).toEqual(["bim_check_output", "bim_run_script", ...Array<string>(pendings + 1).fill("bim_apply_output")]);
  expect(result.ended).toBe(1);
});
