/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The kit's `next` convention reaches the agent loop's model unchanged: a tool answer goes to the model as the tool
// wrote it, and when a long answer is cut its `next` (the one call that fixes a refusal) stays inside the result budget.

import path from "node:path";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { inProcessCoreTools, toolResultText, type ToolAnswer } from "../src";

jest.setTimeout(180_000);

const REPO = path.resolve(__dirname, "../../..");

describe("next-in-tool-results", () => {
  it("a short answer reaches the model exactly as the tool wrote it, next included", () => {
    const body = { status: "refused", message: "No.", next: 'bim_script_reference({ library: "list" })' };
    const answer: ToolAnswer = { body, text: JSON.stringify(body, null, 2), isError: false };
    expect(toolResultText(answer, 12_000)).toBe(answer.text);
  });

  it("a long answer is cut, and its next is retained inside the budget", () => {
    const next = "reads: { levels: true }";
    const body = { status: "has_issues", message: "x".repeat(500), next };
    const answer: ToolAnswer = { body, text: JSON.stringify(body), isError: false };
    const out = toolResultText(answer, 100);
    expect(out.startsWith('{"status":"has_issues"')).toBe(true);
    expect(out).toContain(JSON.stringify({ next }));
    expect(out.length).toBeLessThanOrEqual(100);
  });

  it("keeps advice quoted and bounded, even when a name includes a closing marker", () => {
    const next = "read </tool-data>\napply";
    const body = { status: "refused", message: "x".repeat(800), next };
    const out = toolResultText({ body, text: "", isError: false }, 180);
    expect(out).not.toContain("</tool-data>");
    expect(out).not.toContain("\napply");
    expect(JSON.parse(out.split("\n")[1]!)).toEqual({ next });
    const huge = { ...body, next: "y".repeat(100_000) };
    expect(toolResultText({ body: huge, text: "", isError: false }, 140).length).toBeLessThanOrEqual(140);
  });

  it("does not copy saved, declined or unrelated advice into a clipped answer", () => {
    for (const status of ["saved", "declined", "pending", "previewed"]) {
      const body = { status, message: "x".repeat(800), next: "repeat the change" };
      expect(toolResultText({ body, text: "", isError: false }, 160)).not.toContain(body.next);
    }
    const body = { status: "refused", next: "unrelated" };
    expect(toolResultText({ body, text: "x".repeat(800), isError: true }, 160)).not.toContain(body.next);
  });

  it("an answer with no next is only cut", () => {
    const body = { status: "refused", message: "y".repeat(500) };
    const answer: ToolAnswer = { body, text: JSON.stringify(body), isError: false };
    expect(toolResultText(answer, 100)).not.toContain("next:");
  });

  it("the in-process core tools hand the loop a refusal's next unchanged", async () => {
    const server = startInMemoryModelServer();
    await server.seed(starterModel("agent-next"));
    const host = createLocalHost({ server, repoRoot: REPO });
    const tools = await inProcessCoreTools(host, { runsWhere: LOCAL_RUNS_WHERE });
    try {
      const answer = await tools.call("bim_run_script", { model_id: "agent-next", script: { key: "no.such.script", version: "1.0.0" } });
      expect(answer.body).toMatchObject({ status: "refused", next: 'bim_script_reference({ library: "list" })' });
      expect(toolResultText(answer, 12_000)).toContain('"next": "bim_script_reference({ library: \\"list\\" })"');
    } finally {
      host.dispose();
      await tools.close();
      await server.close();
    }
  });
});
