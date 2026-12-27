/**
 * @jest-environment node
 *
 * What an approval box's answer means. Only a yes the person gave approves;
 * only a no the person gave is a decline. A box that closed, timed out or
 * came back without the field is neither: nothing lands, and nobody is said
 * to have declined.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CancelledNotificationSchema, ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { APPROVAL_ANSWER_MS, APPROVAL_IN_CALL_MS, ELICITATION_UNANSWERED, approvalIoFromRequest, elicitationApproval, elicitationTimedOut, type ApprovalIo, type ApprovalProposal } from "../src";
import { approvalIo } from "../src/scripts/tools";

type Answer = { action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> };

const PROPOSAL: ApprovalProposal = { tool: "bim_apply_output", projectId: "p", modelId: "m", summary: "add a level", tier: "session_allowed" };

const WAYS: readonly (readonly [string, (answer: () => Promise<Answer>) => ApprovalIo])[] = [
  ["the request's own channel", (answer) => approvalIoFromRequest({ sendRequest: answer })],
  ["the server's connection", (answer) => approvalIo({ server: { getClientCapabilities: () => ({ elicitation: { form: {} } }), elicitInput: answer } } as unknown as McpServer)],
];

const CASES: readonly (readonly [Answer, Awaited<ReturnType<ApprovalIo["confirm"]>>])[] = [
  [{ action: "accept", content: { approve: true } }, "approved"],
  [{ action: "accept", content: { approve: false } }, "declined"],
  [{ action: "decline" }, "declined"],
  [{ action: "cancel" }, "unanswered"],
  // A yes only counts as an accepted form with Approve on.
  [{ action: "cancel", content: { approve: true } }, "unanswered"],
  [{ action: "decline", content: { approve: true } }, "declined"],
  [{ action: "accept" }, "unanswered"],
  [{ action: "accept", content: { approve: "true" } }, "unanswered"],
];

describe.each(WAYS)("an approval box asked over %s", (_name, ask) => {
  it.each(CASES)("%j reads as %s, and only an approval lands", async (answer, meaning) => {
    const io = ask(async () => answer);
    expect(await io.confirm("Approve?")).toBe(meaning);
    const decision = await elicitationApproval().decide({}, PROPOSAL, io);
    expect(decision).toEqual(
      meaning === "approved" ? { approved: true, by: "person" }
      : meaning === "declined" ? { approved: false, declined: true, message: "Not applied: you declined it. Nothing changed." }
      : { approved: false, message: ELICITATION_UNANSWERED },
    );
  });

  it("a box that failed lands nothing and is not a decline", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const decision = await elicitationApproval().decide({}, PROPOSAL, ask(async () => { throw new Error("Connection closed"); }));
      expect(decision).toEqual({ approved: false, message: expect.stringContaining("Connection closed") });
    } finally { quiet.mockRestore(); }
  });
});

describe("how long a person has to answer", () => {
  const YES: Answer = { action: "accept", content: { approve: true } };
  const ended: (() => Promise<unknown>)[] = [];
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(async () => {
    jest.useRealTimers();
    await Promise.all(ended.splice(0).map((end) => end()));
  });

  /** A real MCP client and server, whose person answers yes after `ms`. */
  async function personAnswersAfter(ms: number) {
    const server = new McpServer({ name: "approvals", version: "1" });
    const client = new Client({ name: "person", version: "1" }, { capabilities: { elicitation: {} } });
    const answered = jest.fn();
    const ignored = jest.fn();
    server.server.onerror = ignored;
    client.setRequestHandler(ElicitRequestSchema, async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      answered();
      return YES;
    });
    // Answers even when told the request was cancelled, as a client may.
    client.setNotificationHandler(CancelledNotificationSchema, () => {});
    server.registerTool("in_call", {}, async (extra) => ({ content: [{ type: "text", text: JSON.stringify(await elicitationApproval().decide({}, PROPOSAL, approvalIoFromRequest(extra))) }] }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    ended.push(() => client.close());
    return { server, client, answered, ignored };
  }

  it("takes a yes just before an apply's 30 minutes end", async () => {
    const { server } = await personAnswersAfter(APPROVAL_ANSWER_MS - 1_000);
    const decision = elicitationApproval().decide({}, PROPOSAL, approvalIo(server, APPROVAL_ANSWER_MS));
    await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS);
    expect(await decision).toEqual({ approved: true, by: "person" });
  });

  it("says plainly that time ran out, and a later yes changes nothing", async () => {
    const { server, answered, ignored } = await personAnswersAfter(APPROVAL_ANSWER_MS + 1_000);
    const settled = jest.fn();
    const decision = elicitationApproval().decide({}, PROPOSAL, approvalIo(server, APPROVAL_ANSWER_MS));
    void decision.then(settled);
    await jest.advanceTimersByTimeAsync(APPROVAL_ANSWER_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    const refused = { approved: false, message: elicitationTimedOut(APPROVAL_ANSWER_MS) };
    expect(await decision).toEqual(refused);
    expect(refused.message).toContain("30 minutes at most");
    expect(refused.message).not.toMatch(/MCP|-32001|Request timed out/);

    await jest.advanceTimersByTimeAsync(1_000);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(ignored).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("unknown message ID") }));
    expect(settled.mock.calls).toEqual([[refused]]);
  });

  it("gives a call that can't answer pending one minute, and says so", async () => {
    const { client } = await personAnswersAfter(APPROVAL_IN_CALL_MS + 1_000);
    const call = client.callTool({ name: "in_call" }, undefined, { timeout: APPROVAL_ANSWER_MS });
    await jest.advanceTimersByTimeAsync(APPROVAL_IN_CALL_MS);
    const answer = (await call).content as { text: string }[];
    expect(JSON.parse(answer[0]!.text)).toEqual({ approved: false, message: elicitationTimedOut(APPROVAL_IN_CALL_MS) });
    expect(elicitationTimedOut(APPROVAL_IN_CALL_MS)).toContain("1 minute at most");
  });
});
