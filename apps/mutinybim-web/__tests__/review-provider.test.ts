/** @jest-environment node */
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { parseModelReviews, parseReviewDetail, parseReviewContext, ReviewAccessDenied } from "../src/model-reviews";
import { configuredReviews } from "../src/review-provider";

const origin = "http://127.0.0.1:3100";
const target = { userId: "member", modelId: "example", branch: "draft", revision: 4 };
const sessionId = "b2cb54a2-06d1-4a07-9faf-d3abca5f37c9";
const key = "test-only".repeat(4);

async function provider(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected HTTP server");
  const read = configuredReviews(origin, {
    MUTINYBIM_WEB_REVIEWS_URL: "http://127.0.0.1:" + address.port + "/shared", MUTINYBIM_WEB_REVIEWS_KEY: key,
  })!;
  try { return await read({ ...target, sessionId }); }
  finally { server.close(); server.closeAllConnections(); }
}

test("reviews are off unless both settings are explicitly configured", () => {
  expect(configuredReviews(origin, {})).toBeUndefined();
  expect(() => configuredReviews(origin, { MUTINYBIM_WEB_REVIEWS_KEY: key })).toThrow();
  for (const url of ["http://127.0.0.1:8181", "https://example.org/?x=3", "https://name@example.org", "http://example.org"]) {
    expect(() => configuredReviews("https://app.example", { MUTINYBIM_WEB_REVIEWS_URL: url, MUTINYBIM_WEB_REVIEWS_KEY: key })).toThrow();
  }
});

test("only the admitted target is sent, and only display fields come back", async () => {
  const item = { title: "Clearance", firm: "River Workshop", summary: "Allow extra space above the ceiling.", revision: 4 };
  let request;
  const rows = await provider(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    request = [req.method, req.url, req.headers.authorization, req.headers.cookie, req.headers["x-review-session-id"], JSON.parse(body)];
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ reviews: [{ ...item, notes: "not for display" }] }));
  });
  expect(request).toEqual(["POST", "/shared", "Bearer " + key, undefined, sessionId, target]);
  expect(rows).toEqual([item]);
});

test("access refusals are distinct from provider outages and never return service details", async () => {
  for (const status of [403, 404]) {
    await expect(provider((_req, res) => res.writeHead(status).end("details"))).rejects.toBeInstanceOf(ReviewAccessDenied);
  }
  await expect(provider((_req, res) => res.writeHead(503).end("details"))).rejects.toThrow("Reviews unavailable");
});

test("a redirect, a large response and malformed rows fail closed", async () => {
  let calls = 0;
  await expect(provider((_req, res) => {
    calls++;
    res.writeHead(307, { Location: "/other" }).end();
  })).rejects.toThrow();
  expect(calls).toBe(1);
  for (const data of [{ reviews: [{}] }, { reviews: [], other: "x".repeat(524288) }]) {
    await expect(provider((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    })).rejects.toThrow();
  }
});

test("hosted reviews offer only distinct, readable firm choices", () => {
  const first = { name: "East Office", key: "one" };
  const valid = { choices: [first], selected: "one", version: "active" };
  expect(parseReviewContext({ ...valid, extra: true, choices: [{ ...first, extra: true }] })).toEqual(valid);
  for (const bad of [
    { ...valid, selected: "missing" },
    { ...valid, choices: [first, { key: "two", name: "EAST  office" }] },
    { ...valid, choices: [first, { key: "one", name: "Another office" }] },
    { ...valid, choices: [{ ...first, name: sessionId }] },
  ]) expect(() => parseReviewContext(bad)).toThrow();
});

test("hosted reviews opt in to firm selection and pass the resulting version to the reader", async () => {
  const requests: unknown[] = [];
  const choice = { key: "one", version: "first" };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push([req.url, req.headers["x-review-session-id"], req.headers["x-review-context-version"], JSON.parse(body)]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(req.url === "/shared/context"
      ? { choices: [{ name: "East Office", key: "one" }], selected: "one", version: "second" }
      : { reviews: [] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected HTTP server");
    const env = { MUTINYBIM_WEB_REVIEWS_URL: "http://127.0.0.1:" + address.port + "/shared", MUTINYBIM_WEB_REVIEWS_KEY: key };
    expect(configuredReviews(origin, env)?.context).toBeUndefined();
    const reader = configuredReviews(origin, { ...env, MUTINYBIM_WEB_REVIEW_CONTEXT: "1" })!;
    const subject = { ...target, sessionId };
    const context = await reader.context!(subject, choice);
    await reader(subject, context.version);
    expect(requests).toEqual([
      ["/shared/context", sessionId, undefined, { ...target, selection: choice }],
      ["/shared", sessionId, "second", target],
    ]);
  } finally { server.close(); server.closeAllConnections(); }
});

test("review sheets are an explicit opt-in and send only the exact review and context", async () => {
  const card = { title: "Plan", summary: "Check this area.", firm: "Studio", revision: 4, detailKey: "shared-one" };
  const mark = { shape: "line", x1: 0, y1: 100, x2: 1000, y2: 600 };
  const detail = { detailKey: card.detailKey, revision: 4, sheet: { name: "Lobby", width: 1000, height: 600 }, markups: [mark] };
  const calls: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push([req.url, req.headers["x-review-session-id"], req.headers["x-review-context-version"], req.headers["x-review-details"], JSON.parse(body)]);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(req.url === "/shared/detail" ? detail : { reviews: [card] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected HTTP server");
    const env = { MUTINYBIM_WEB_REVIEWS_URL: "http://127.0.0.1:" + address.port + "/shared", MUTINYBIM_WEB_REVIEWS_KEY: key };
    expect(configuredReviews(origin, { ...env, MUTINYBIM_WEB_REVIEW_CONTEXT: "1" })?.detail).toBeUndefined();
    expect(configuredReviews(origin, { ...env, MUTINYBIM_WEB_REVIEW_DETAILS: "1" })?.detail).toBeUndefined();
    const reader = configuredReviews(origin, { ...env, MUTINYBIM_WEB_REVIEW_CONTEXT: "1", MUTINYBIM_WEB_REVIEW_DETAILS: "1" })!;
    const subject = { ...target, sessionId };
    expect(await reader(subject, "current")).toEqual([card]);
    expect(await reader.detail!(subject, "current", card.detailKey)).toEqual(detail);
    expect(calls).toEqual([
      ["/shared", sessionId, "current", "1", target],
      ["/shared/detail", sessionId, "current", "1", { ...target, detailKey: card.detailKey }],
    ]);
  } finally { server.close(); server.closeAllConnections(); }
  expect(() => parseModelReviews([card, card], true)).toThrow();
  for (const invalid of [
    { detailKey: "other" }, { revision: 3 }, { markups: [] }, { markups: Array(33).fill(mark) },
    { sheet: { ...detail.sheet, width: 1001 } }, { sheet: { ...detail.sheet, name: sessionId } },
    ...[{ x1: -1 }, { x2: 1001 }, { y1: 1.5 }, { y2: 601 }, { shape: "svg" }, { x1: 1000, y1: 600 }, { shape: "rect", y1: 600 }]
      .map(change => ({ markups: [{ ...mark, ...change }] })),
  ]) expect(() => parseReviewDetail({ ...detail, ...invalid }, card)).toThrow();
});

test("watch requires both optional features and cancels stalled response headers and silent streams", async () => {
  const { watchReview } = await import("../src/review-watch");
  const env = { MUTINYBIM_WEB_REVIEWS_URL: "http://127.0.0.1:4111/shared", MUTINYBIM_WEB_REVIEWS_KEY: key, MUTINYBIM_WEB_REVIEW_WATCH: "1" };
  expect(configuredReviews(origin, env)?.watch).toBeUndefined();
  expect(configuredReviews(origin, { ...env, MUTINYBIM_WEB_REVIEW_CONTEXT: "1" })?.watch).toBeUndefined();
  const controller = new AbortController();
  const pulse = jest.fn(), lost = jest.fn();
  jest.useFakeTimers();
  try {
    const headers = Promise.withResolvers<Response>();
    const ended = jest.fn();
    const opening = watchReview(controller, () => headers.promise, pulse, lost).then(ended);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(controller.signal.aborted).toBe(true);
    expect(lost).toHaveBeenCalledTimes(1);
    expect(ended).toHaveBeenCalledTimes(1);
    const cancel = jest.fn();
    headers.resolve(new Response(new ReadableStream<Uint8Array>({ cancel })));
    await opening;
    await jest.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pulse).not.toHaveBeenCalled();
    const watch = new AbortController();
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(Uint8Array.of(1)); } });
    const pending = watchReview(watch, async () => new Response(stream, { headers: { "content-type": "application/octet-stream" } }), pulse, lost);
    await jest.advanceTimersByTimeAsync(29_999);
    expect(pulse).toHaveBeenCalledTimes(1);
    expect(watch.signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(watch.signal.aborted).toBe(true);
    expect(lost).toHaveBeenCalledTimes(2);
  } finally { jest.useRealTimers(); }
});

test("enabling live lists never silently falls back to summaries without a watch", () => {
  const env = {
    MUTINYBIM_WEB_REVIEWS_URL: "http://127.0.0.1:4111/shared", MUTINYBIM_WEB_REVIEWS_KEY: key,
    MUTINYBIM_WEB_REVIEW_CONTEXT: "1", MUTINYBIM_WEB_REVIEW_DETAILS: "1", MUTINYBIM_WEB_REVIEW_WATCH: "1",
    MUTINYBIM_WEB_REVIEW_LIST_WATCH: "1",
  };
  expect(configuredReviews(origin, env)?.listWatch).toBeDefined();
  for (const name of Object.keys(env).filter(name => name !== "MUTINYBIM_WEB_REVIEW_LIST_WATCH")) {
    expect(() => configuredReviews(origin, { ...env, [name]: undefined })).toThrow("Live review lists require");
  }
});
