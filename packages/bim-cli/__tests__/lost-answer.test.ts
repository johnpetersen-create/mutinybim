/**
 * @jest-environment node
 *
 * A server's answer that never arrives whole. The command says so at once,
 * instead of waiting three minutes and blaming a slow server, and never sends
 * a call twice. Also: the terminal question closes when nobody waits for it.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runMutiny } from "../src/cli";
import { askInTerminal } from "../src/native";

type Call = { id?: number; method: string; params?: { name?: string; protocolVersion?: string } };

let server: Server;
let calls: string[];
let answerTool: (res: ServerResponse, call: Call, event: (value: unknown) => string) => void;
let dir: string;

beforeEach(async () => {
  calls = [];
  dir = await mkdtemp(path.join(tmpdir(), "lost-answer-"));
  server = createServer((req, res) => {
    const reply = (body: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/cli/account") return reply({ name: "Tester", scope: "cli:member:office", project_id: "hosted", models: [] });
    if (req.method !== "POST") return reply({}, 405);
    let text = "";
    req.on("data", (part: Buffer) => { text += part.toString(); }).on("end", () => {
      const call = JSON.parse(text) as Call;
      if (call.id === undefined) return void res.writeHead(202).end();
      if (call.method === "initialize") return reply({ jsonrpc: "2.0", id: call.id, result: { protocolVersion: call.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });
      calls.push(call.params?.name ?? call.method);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": open\n\n");
      answerTool(res, call, (value) => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } })}\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  jest.replaceProperty(process, "env", { MUTINYBIM_SERVER: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, MUTINYBIM_TOKEN: "fixture" });
});
afterEach(async () => {
  jest.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

async function mutiny(...argv: string[]) {
  const out: string[] = [], err: string[] = [];
  const code = await runMutiny(argv, {
    repoRoot: path.resolve(__dirname, "../../.."),
    readFile: async (file) => new Uint8Array(await readFile(file)),
    readFileIfExists: async (file) => new Uint8Array(await readFile(file)),
    writeFile: (file) => Promise.reject(new Error(`Unexpected write of ${file}`)),
    stdout: (text) => out.push(text), stderr: (text) => err.push(text),
    untilStopped: () => Promise.resolve(),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const LOST = "Remote command failed: the connection closed before the server answered (tool error -32000). If you were saving a change, check the model before you run this again.";

test.each<[string, typeof answerTool]>([
  ["the connection drops", (res) => void setTimeout(() => res.destroy(), 50)],
  ["the connection drops partway through the answer", (res, _call, event) => void res.write(event({ revision: 7 }).slice(0, -30), () => setTimeout(() => res.destroy(), 50))],
  ["the server ends the stream without an answer", (res) => void res.end()],
])("%s: the command says so at once", async (_name, how) => {
  answerTool = how;
  expect(await mutiny("info", "--model", "office")).toEqual({ code: 1, out: "", err: LOST });
  expect(calls).toEqual(["bim_model_summary"]);
}, 30_000);

test("an answer that arrives in pieces is read as before", async () => {
  answerTool = (res, _call, event) => {
    const text = Buffer.from(event({ revision: 7, name: "Café" })), half = text.indexOf(0xc3) + 1;
    res.write(text.subarray(0, half), () => setTimeout(() => res.end(text.subarray(half)), 50));
  };
  const { code, out, err } = await mutiny("info", "--model", "office");
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(JSON.parse(out)).toEqual({ revision: 7, name: "Café" });
}, 30_000);

test("a save whose answer is lost is unconfirmed, not refused, and is sent once", async () => {
  answerTool = (res, call, event) => {
    if (call.params?.name === "bim_check_output") return void res.end(event({ findings: [] }));
    if (call.params?.name === "bim_run_script") return void res.end(event({ status: "previewed", branch: null, apply_with: { args: { project_id: "hosted", model_id: "office", branch: "main" } } }));
    setTimeout(() => res.destroy(), 50);
  };
  const file = path.join(dir, "level.ts");
  await writeFile(file, 'import { defineScript } from "@permitzip/bim-script";\nexport default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run() {} });\n');
  const { code, out, err } = await mutiny("run", file, "--model", "office", "--main", "--apply", "--json");
  expect({ code, err }).toEqual({ code: 1, err: expect.stringMatching(/^Review the proposed change at \S+$/) });
  expect(JSON.parse(out)).toEqual({ status: "pending", message: "The save could not be confirmed. Check the model and approvals before trying again." });
  expect(calls).toEqual(["bim_check_output", "bim_run_script", "bim_apply_output"]);
}, 30_000);

test("the terminal question takes a yes or no, and closes once nobody waits for the answer", async () => {
  const ask = (signal: AbortSignal, typed?: string) => {
    const input = new PassThrough();
    if (typed) input.write(typed);
    return askInTerminal("Apply? [y/N] ", signal, input, new PassThrough());
  };
  const open = new AbortController();
  expect(await ask(open.signal, "y\n")).toEqual({ action: "accept", content: { approve: true } });
  expect(await ask(open.signal, "\n")).toEqual({ action: "decline" });
  const disconnected = new PassThrough();
  const closing = askInTerminal("Apply? [y/N] ", open.signal, disconnected, new PassThrough());
  disconnected.end();
  expect(await closing).toEqual({ action: "cancel" });
  const waiting = ask(open.signal);
  open.abort();
  expect(await waiting).toEqual({ action: "cancel" });
});
