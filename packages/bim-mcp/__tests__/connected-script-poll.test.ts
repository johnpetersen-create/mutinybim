/** @jest-environment node */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { APPROVAL_ANSWER_MS } from "../src/approvals";
import { runConnectedScript } from "../src/examples";

const target = { model_id: "house", project_id: "site" };
const args = { ...target, branch: "main", base_revision: 7, output_hash: "checked" };
const pending = { status: "pending", apply_id: "apply_1", model_id: "house" };
const saved = { ...pending, status: "saved", revision: 8, landed_on: { model_id: "house", branch: "main" } };
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

function connection() {
  const client = new Client({ name: "connected-run", version: "1" });
  const call = jest.spyOn(client, "callTool")
    .mockResolvedValueOnce(reply({ findings: [] }))
    .mockResolvedValueOnce(reply({ status: "previewed", branch: null, apply_with: { args } }));
  const beforeApply = jest.fn();
  const run = () => runConnectedScript(client, target, "script", { apply: true, beforeApply });
  return { call, beforeApply, run };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it("keeps the client and exact preview arguments until the original apply saves", async () => {
  const { call, run, beforeApply } = connection();
  call.mockResolvedValueOnce(reply(pending)).mockResolvedValueOnce(reply(pending)).mockResolvedValueOnce(reply(saved));
  const result = run();
  await jest.advanceTimersByTimeAsync(500);
  expect(await result).toMatchObject({ ok: true, applied: saved });
  expect(beforeApply).toHaveBeenCalledTimes(1);
  const sends = call.mock.calls.slice(2);
  expect(sends.map(([request]) => request)).toEqual(Array(3).fill({ name: "bim_apply_output", arguments: args }));
  expect(sends.map(([, , options]) => options?.timeout)).toEqual([180_000, 179_750, 179_500]);
});

it.each(["refused", "not_approved", "stale_preview"])("stops after %s even after a pending reply", async status => {
  const { call, run } = connection();
  const final = { status, apply_pending: status === "refused" };
  call.mockResolvedValueOnce(reply(pending)).mockResolvedValueOnce(reply(final));
  const result = run();
  await jest.advanceTimersByTimeAsync(500);
  expect(await result).toMatchObject({ ok: false, applied: final });
  expect(call).toHaveBeenCalledTimes(4);
});

it.each([
  { ...pending, apply_id: "" },
  { ...pending, model_id: "other" },
  { ...saved, apply_id: "other" },
  { ...saved, model_id: "other" },
  { ...saved, landed_on: { model_id: "other", branch: "main" } },
])("cannot continue with a different target or receipt (%#)", async wrong => {
  const { call, run } = connection();
  call.mockResolvedValueOnce(reply(pending)).mockResolvedValueOnce(reply(wrong));
  const result = run();
  await jest.advanceTimersByTimeAsync(500);
  expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  expect(call).toHaveBeenCalledTimes(4);
});

it("uses one three-minute deadline including the first apply and the last poll", async () => {
  const { call, run } = connection();
  call.mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve, 179_500));
    return reply(pending);
  }).mockRejectedValueOnce(new McpError(ErrorCode.RequestTimeout, "timeout"));
  const result = run();
  await jest.advanceTimersByTimeAsync(180_000);
  expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  expect(call.mock.calls[3]?.[2]?.timeout).toBe(250);
  expect(call).toHaveBeenCalledTimes(4);
});

it("keeps the last receipt and stops polling when a save reply is truncated", async () => {
  const { call, run } = connection();
  call.mockResolvedValueOnce(reply(pending)).mockResolvedValueOnce({ content: [{ type: "text", text: '{"status":"saved",' }] });
  const result = run();
  await jest.advanceTimersByTimeAsync(500);
  expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  expect(call).toHaveBeenCalledTimes(4);
});

describe("while a person decides", () => {
  const asking = { ...pending, waiting_for: "approval" };
  /** Pending until `ms` after the apply was first sent, then saved. */
  function savesAfter(ms: number, waiting: Record<string, unknown>) {
    const connected = connection();
    let first: number | undefined;
    connected.call.mockImplementation(async () => {
      first ??= performance.now();
      return reply(performance.now() - first < ms ? waiting : saved);
    });
    return connected;
  }

  it("outlasts the approval question it shows, and leaves the save its own three minutes", async () => {
    const { run } = savesAfter(APPROVAL_ANSWER_MS + 170_000, asking);
    const result = run();
    await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS + 180_000);
    expect(await result).toMatchObject({ ok: true, applied: saved });
  });

  it("counts only the observed approval wait when a quick yes is followed by a stalled save", async () => {
    const { call, run } = connection();
    call.mockImplementation(async () => reply(performance.now() < 40_000 ? asking : { ...pending, waiting_for: "saving" }));
    const result = run();
    await jest.advanceTimersByTimeAsync(40_250);
    expect(call.mock.calls.at(-1)?.[2]?.timeout).toBe(179_750);
    await jest.advanceTimersByTimeAsync(179_750);
    expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  });

  it("still stops in the end", async () => {
    const { run } = savesAfter(Infinity, asking);
    const result = run();
    await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS + 180_000);
    expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  });

  it("does not wait longer for an approvals page, which stays open without it", async () => {
    const { run } = savesAfter(Infinity, { ...asking, approval_url: "https://mutiny.example/approvals/1" });
    const result = run();
    await jest.advanceTimersByTimeAsync(180_000);
    expect(await result).toMatchObject({ ok: false, applied: { status: "pending", apply_id: pending.apply_id } });
  });
});
