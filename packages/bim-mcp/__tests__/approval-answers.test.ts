/**
 * @jest-environment node
 *
 * What an approval box's answer means. Only a yes the person gave approves;
 * only a no the person gave is a decline. A box that closed, timed out or
 * came back without the field is neither: nothing lands, and nobody is said
 * to have declined.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ELICITATION_UNANSWERED, approvalIoFromRequest, elicitationApproval, type ApprovalIo, type ApprovalProposal } from "../src";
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

  it("a box nobody answered in time lands nothing and is not a decline", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const decision = await elicitationApproval().decide({}, PROPOSAL, ask(async () => { throw new Error("Request timed out"); }));
      expect(decision).toEqual({ approved: false, message: expect.stringContaining("Request timed out") });
    } finally { quiet.mockRestore(); }
  });
});
