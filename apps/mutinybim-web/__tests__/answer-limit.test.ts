/** @jest-environment node */
import { fork, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withinLimit } from "../src/answer-limit";
import { webRest } from "../src/db-supabase";

/** Answers "/" at once and "/silent" never, in its own process so a held-up test can't hold it up. */
const SERVICE = `import http from "node:http";
const server = http.createServer((req, res) => {
  process.send({ asked: req.method });
  if (req.url.startsWith("/silent")) return;
  if (req.url === "/half") { res.write("["); return; }
  res.end("[]");
});
server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));`;

let dir: string;
let service: ChildProcess;
let origin: string;
const asked: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "answer-limit-"));
  const file = path.join(dir, "service.mjs");
  await writeFile(file, SERVICE);
  service = fork(file, { execArgv: [] });
  const port = await new Promise<number>((resolve) => service.on("message", (message: { port?: number; asked?: string }) => {
    if (message.port) resolve(message.port);
    if (message.asked) asked.push(message.asked);
  }));
  origin = `http://127.0.0.1:${port}`;
});
afterAll(async () => {
  service.kill();
  await rm(dir, { recursive: true, force: true });
});

/** Other work in one piece, as a large model's check is. */
function holdUp(ms: number): void {
  for (const until = performance.now() + ms; performance.now() < until;);
}

const read = (url: string, limit: number) => withinLimit(limit, async (signal) => (await fetch(`${origin}${url}`, { method: "POST", signal })).text());

describe("the limit on another service's answer", () => {
  it("reads an answer that came in time, even when other work held the loop past the limit", async () => {
    asked.length = 0;
    await read("/", 5000);
    // Its answer can get here before the service's note that it was asked.
    while (asked.length < 1) await new Promise((resolve) => setTimeout(resolve, 10));
    asked.length = 0;
    const answer = read("/", 1000);
    // The request leaves, and the answer comes back while the loop is held.
    await new Promise((resolve) => setImmediate(resolve));
    holdUp(1500);
    await expect(answer).resolves.toBe("[]");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toEqual(["POST"]);
  });

  it.each(["/silent", "/half"])("still gives up on a service that never finishes (%s), and doesn't ask it again", async (url) => {
    asked.length = 0;
    const since = performance.now();
    await expect(read(url, 700)).rejects.toMatchObject({ name: "TimeoutError", code: 23 });
    expect(performance.now() - since).toBeLessThan(5000);
    expect(asked).toEqual(["POST"]);
  });

  it("ends a database write nobody answers after 10 s of waiting, and never sends it twice", async () => {
    asked.length = 0;
    const database = webRest({ url: `${origin}/silent`, secretKey: "test-secret" });
    const since = performance.now();
    await expect(database.request("/rest/v1/models", { method: "POST", body: {} })).rejects.toMatchObject({ name: "TimeoutError", code: 23 });
    expect(performance.now() - since).toBeGreaterThanOrEqual(9_900);
    expect(performance.now() - since).toBeLessThan(15_000);
    // Long enough for a second one to arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(asked).toEqual(["POST"]);
  }, 30_000);
});
