/**
 * @jest-environment node
 *
 * End-to-end MCP tests for #2793 cross-branch agent coordination:
 * - Core tool budget strictly <= 10 tools (zero new MCP tools)
 * - Whole-model read creates zero assignments or notifications
 * - Routine coordination requires zero extra human approval when permitted by project settings
 * - Confirming a source-cited question resolution ALWAYS requires explicit human confirmation
 * - Multi-branch preview surfaces overlapping assignments & affected dependents
 * - Apply surfaces changed assumptions when a dependency went stale
 * - Zero server-side inference / works across independent agent clients
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { CORE_TOOL_BUDGET, LOCAL_SCHEMAS, createBimToolServer, elicitationApproval, type ApprovalGate, type BimToolHost } from "../src";
import { createLocalHost, startInMemoryModelServer, type LocalModelServer } from "../src/local";

const REPO_ROOT = resolve(__dirname, "../../..");

function jsonOf(result: unknown): Record<string, unknown> {
  const text = ((result as { content?: { text?: string }[] }).content ?? [])[0]?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

function modelWithRtu(): ModelState {
  const roof: BimElement = {
    id: asElementId("Roof"), kind: "level", version: 1, authoredRev: {}, name: "Roof", elevationMm: 8000,
  } as unknown as BimElement;
  let model: ModelState = {
    modelId: "coord-mcp",
    revision: asRevision(1),
    elements: { Roof: roof },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const setupCmds: Command[] = [
    {
      type: "save_part_types",
      types: [
        {
          typeId: "t-rtu",
          definition: {
            familyName: "Rooftop Unit",
            typeName: "RTU-Std",
            category: "mechanical_equipment",
            typeParams: [],
            typeValues: {},
            instanceParams: [{ name: "weight", label: "Operating Weight", kind: "number", default: 10800 }],
            tagFields: ["mark"],
            source: { kind: "builtin", libraryVersion: "1" },
            connectors: [],
            geometry: [{ kind: "box", center: [0, 0, 600], size: [2000, 1500, 1200] }],
            symbol: [{ kind: "rect", center: [0, 0], size: [2000, 1500] }],
          },
        },
      ],
    } as Command,
    {
      type: "place_part",
      partId: "rtu-3",
      typeId: "t-rtu",
      levelId: "Roof",
      discipline: "mechanical",
      position: { x: 4000, y: 5000 },
      offsetMm: 0,
      rotationDeg: 0,
      mark: "RTU-3",
      values: { weight: 10800 },
    } as Command,
  ];
  for (const cmd of setupCmds) {
    const res = executeCommand(model, cmd);
    if (!res.ok) throw new Error(`modelWithRtu setup failed: ${res.error.message}`);
    model = res.model;
  }
  return model;
}

describe("MCP cross-branch agent coordination (#2793)", () => {
  let models: LocalModelServer;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer({ branches: true });
    await models.seed(modelWithRtu());
  });

  afterAll(async () => {
    await models.close();
  });

  async function connectAgent(approve: "ask" | "auto", elicitAccept?: boolean, duringApproval?: () => Promise<void>, over: Partial<BimToolHost> = {}) {
    const local = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve });
    let prompts = 0;
    const inner = elicitationApproval();
    const customGate: ApprovalGate | undefined =
      approve === "ask" && elicitAccept !== undefined
        ? {
            mode: "elicitation",
            async decide(extra, proposal) {
              return inner.decide(extra, proposal, {
                confirm: async () => {
                  prompts += 1;
                  await duringApproval?.();
                  return elicitAccept ? "approved" : "declined";
                },
              });
            },
          }
        : undefined;
    const host = { ...local, ...over, ...(customGate ? { approvals: customGate } : {}) };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
    const client = new Client({ name: "agent-client", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return {
      client,
      prompts: () => prompts,
      call: async (name: string, args: Record<string, unknown>) => jsonOf(await client.callTool({ name, arguments: args })),
      close: async () => { await client.close(); },
    };
  }

  it("keeps core tool list <= 10, produces zero noise on whole-model read, auto-applies routine coordination under ask mode, surfaces impacts in preview, and demands human confirmation for question decisions", async () => {
    const agentAsk = await connectAgent("ask", true);
    const agentAutoNoElicit = await connectAgent("auto");

    try {
      // 1. Core tool budget strictly <= 10
      const listed = await agentAsk.client.listTools();
      expect(listed.tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);

      // 2. Whole-model read creates ZERO assignments and ZERO notifications
      const summaryBefore = await agentAsk.call("bim_model_summary", { model_id: "coord-mcp" });
      expect(summaryBefore.coordination).toBeUndefined();

      // Create two branches (Mechanical and Structural) using agentAutoNoElicit
      const makeBranch = async (name: string) => {
        const source = `import { branches, defineScript } from "@permitzip/bim-script"; export default defineScript({ kind: "layout", reads: {}, run(ctx) { branches.create(ctx, { name: ${JSON.stringify(name)} }); } });`;
        const prev = await agentAutoNoElicit.call("bim_run_script", { model_id: "coord-mcp", script: { source } });
        const applied = await agentAutoNoElicit.call("bim_apply_output", (prev.apply_with as { args: Record<string, unknown> }).args);
        expect(applied.status).toBe("saved");
      };
      await makeBranch("Mechanical");
      await makeBranch("Structural");

      // 3. Routine claim & dependency on Structural under --approve ask -> lands WITHOUT prompting the human (0 prompts) and ZERO model revision bump!
      const claimAndDepSource = (id?: string) => `
        import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({
          kind: "layout",
          reads: { coordination: true },
          run(ctx) {
            branches.claimWork(ctx, { summary: "Sizing roof framing for RTU-3", scope: { disciplines: ["structure"], levelIds: ["Roof"] } });
            branches.dependOn(ctx, { ${id ? `dependencyId: ${JSON.stringify(id)}, ` : ""}elementId: "rtu-3", fields: ["values.weight"], assumption: "Roof beams sized for 10,800 lb" });
          },
        });
      `;
      const claimPrev = await agentAsk.call("bim_run_script", { model_id: "coord-mcp", branch: "Structural", script: { source: claimAndDepSource() } });
      expect(claimPrev.status).toBe("previewed");
      expect(claimPrev.lands_without_approval).toBe(true);
      const claimApply = await agentAsk.call("bim_apply_output", (claimPrev.apply_with as { args: Record<string, unknown> }).args);
      expect(claimApply.status).toBe("saved");
      expect(claimApply.model_revision_unchanged).toBe(true);
      expect(agentAsk.prompts()).toBe(0);

      // The second action would update Structural's dependency using Mechanical's values.
      // Refuse the whole request before the first claim can persist.
      const [, { dependency }] = claimApply.coordination_results as [unknown, { dependency: { id: string } }];
      const mechanical = { model_id: "coord-mcp", branch: "Mechanical" };
      const wrong = await agentAsk.call("bim_run_script", { ...mechanical, script: { source: claimAndDepSource(dependency.id) } });
      expect(await agentAsk.call("bim_apply_output", (wrong.apply_with as { args: Record<string, unknown> }).args))
        .toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringMatching(/branch/i) });
      expect(await agentAsk.call("bim_model_summary", mechanical)).toMatchObject({
        coordination: { assignments: [{ branch: "Structural" }] },
      });

      // 4. Mechanical previews changing RTU-3 weight -> preview automatically surfaces Structural's affected dependency!
      const editRtuSource = `
        import { defineScript } from "@permitzip/bim-script";
        export default defineScript({
          kind: "layout",
          reads: { ids: ["rtu-3"], partTypes: ["t-rtu"] },
          run(ctx) {
            ctx.edit({ type: "set_parameters", id: "rtu-3", scope: "instance", values: { weight: 12400 } });
            ctx.label("Update RTU-3 operating weight to 12,400 lb");
          },
        });
      `;
      const rtuPrev = await agentAutoNoElicit.call("bim_run_script", { model_id: "coord-mcp", branch: "Mechanical", script: { source: editRtuSource } });
      expect(rtuPrev.status).toBe("previewed");
      const prevCoord = rtuPrev.coordination as { affected_dependents?: { element_id?: string; changes?: { field: string; previous: unknown; current: unknown }[] }[] };
      expect(prevCoord?.affected_dependents?.length).toBeGreaterThanOrEqual(1);
      expect(prevCoord.affected_dependents![0]!.changes).toEqual([{ field: "values.weight", previous: 10800, current: 12400 }]);

      // The support edit itself stays byte-for-byte identical as Mechanical changes.
      const supportEdit = {
        model_id: "coord-mcp", branch: "Structural",
        script: { source: `import { defineScript } from "@permitzip/bim-script";
          export default defineScript({ kind: "layout", reads: { ids: ["Roof"] },
            run(ctx) {
              ctx.edit({ type: "update_level", levelId: "Roof", name: "Roof supports" });
              ctx.label("Name the support level");
            } });` },
      };
      const before = await agentAutoNoElicit.call("bim_run_script", supportEdit);
      expect(before.status).toBe("previewed");

      // Apply the RTU-3 weight change on Mechanical
      const rtuApplied = await agentAutoNoElicit.call("bim_apply_output", (rtuPrev.apply_with as { args: Record<string, unknown> }).args);
      expect(rtuApplied.status).toBe("saved");
      await new Promise((r) => setTimeout(r, 30));

      // 5. Structural summary automatically surfaces the unread weight change notice!
      const structSummary = await agentAsk.call("bim_model_summary", { model_id: "coord-mcp", branch: "Structural" });
      const sumCoord = structSummary.coordination as { unread_notices_count?: number; unread_notices?: { element_id?: string }[] };
      expect(sumCoord?.unread_notices_count).toBeGreaterThanOrEqual(1);
      expect(sumCoord?.unread_notices?.some((n) => n.element_id === "rtu-3")).toBe(true);

      const original = (before.apply_with as { args: Record<string, unknown> }).args;
      expect(original.base_revision).toEqual(expect.any(Number));
      const stale = await agentAutoNoElicit.call("bim_apply_output", original);
      expect(stale).toMatchObject({ status: "stale_preview", nothing_changed: true });
      const fresh = await agentAutoNoElicit.call("bim_run_script", supportEdit);
      expect(fresh).toMatchObject({
        status: "previewed", apply_with: { args: { base_revision: original.base_revision } },
        coordination: { changed_assumptions: [{
          changes: [{ field: "values.weight", previous: 10800, current: 12400 }],
        }] },
      });
      const accepted = await agentAutoNoElicit.call("bim_apply_output", (fresh.apply_with as { args: Record<string, unknown> }).args);
      expect(accepted.status).toBe("saved");

      // A change during the approval prompt must also invalidate the reviewed values.
      const waiting = await connectAgent("ask", true, async () => {
        const next = await agentAutoNoElicit.call("bim_run_script", {
          model_id: "coord-mcp", branch: "Mechanical", script: { source: editRtuSource.replace("12400", "13000") },
        });
        const result = await agentAutoNoElicit.call("bim_apply_output", (next.apply_with as { args: Record<string, unknown> }).args);
        expect(result.status).toBe("saved");
      });
      try {
        const preview = await waiting.call("bim_run_script", {
          ...supportEdit, script: { source: supportEdit.script.source.replace("Roof supports", "Second design") },
        });
        const result = await waiting.call("bim_apply_output", (preview.apply_with as { args: Record<string, unknown> }).args);
        expect(waiting.prompts()).toBe(1);
        expect(result).toMatchObject({ status: "stale_preview", nothing_changed: true });
      } finally {
        await waiting.close();
      }

      // 6. Propose a source-cited question resolution (auto-allowed under policy), then confirm requires explicit human elicitation!
      const proposeSource = `
        import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({
          kind: "layout",
          reads: { coordination: true },
          run(ctx) {
            branches.proposeQuestionResolution(ctx, {
              questionId: "q-roof-curb",
              questionNumber: "Q-7",
              proposedAnswer: "Use 18-inch insulated roof curb per mechanical spec 23 74 13.",
              sources: [{ kind: "specification", title: "Division 23 Mechanical Spec", reference: "23 74 13 §2.4" }],
            });
          },
        });
      `;
      const propPrev = await agentAsk.call("bim_run_script", { model_id: "coord-mcp", branch: "Mechanical", script: { source: proposeSource } });
      const propApply = await agentAsk.call("bim_apply_output", (propPrev.apply_with as { args: Record<string, unknown> }).args);
      expect(propApply.status).toBe("saved");
      expect(agentAsk.prompts()).toBe(0);
      const proposalId = ((propApply.coordination_results as { proposal?: { id: string } }[])[0]?.proposal?.id)!;
      expect(proposalId).toBeTruthy();

      const confirmSource = `
        import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({
          kind: "layout",
          reads: { coordination: true },
          run(ctx) {
            branches.confirmQuestionResolution(ctx, { proposalId: ${JSON.stringify(proposalId)}, decision: "confirm", note: "Approved by lead" });
          },
        });
      `;
      // Without elicitation (even under --approve auto), confirming a project decision is REFUSED!
      const confPrevAuto = await agentAutoNoElicit.call("bim_run_script", { model_id: "coord-mcp", branch: "Mechanical", script: { source: confirmSource } });
      expect(confPrevAuto.approval_asks).toBe("every_time");
      const confAutoRefused = await agentAutoNoElicit.call("bim_apply_output", (confPrevAuto.apply_with as { args: Record<string, unknown> }).args);
      expect(confAutoRefused.status).not.toBe("saved");

      // With human elicitation confirmation, it prompts once and succeeds!
      const confPrevAsk = await agentAsk.call("bim_run_script", { model_id: "coord-mcp", branch: "Mechanical", script: { source: confirmSource } });
      const confAskApplied = await agentAsk.call("bim_apply_output", (confPrevAsk.apply_with as { args: Record<string, unknown> }).args);
      expect(agentAsk.prompts()).toBe(1);
      expect(confAskApplied.status).toBe("saved");
    } finally {
      await agentAsk.close();
      await agentAutoNoElicit.close();
    }
  }, 60_000);

  it("refuses to save when the coordination board can't be read, and saves once it can", async () => {
    const agent = await connectAgent("auto");
    const real = AgentSession.prototype.request;
    let offline = false;
    const request = jest.spyOn(AgentSession.prototype, "request").mockImplementation(function (this: AgentSession, message) {
      return offline && message.type === "coordination_read" ? Promise.reject(new Error("board offline")) : real.call(this, message);
    });
    const preview = (name: string, coordination = false) => agent.call("bim_run_script", {
      model_id: "coord-mcp",
      script: { source: `import { defineScript } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: { ids: ["Roof"], coordination: ${coordination} }, run(ctx) {
          ctx.edit({ type: "update_level", levelId: "Roof", name: ${JSON.stringify(name)} });
          ctx.label("Rename the roof level");
        } });` },
    });
    const apply = (seen: Record<string, unknown>) =>
      agent.call("bim_apply_output", (seen.apply_with as { args: Record<string, unknown> }).args);
    try {
      for (const previewOffline of [true, false]) {
        offline = previewOffline;
        const seen = await preview(`Roof ${previewOffline}`);
        expect(seen.status).toBe("previewed");
        if (previewOffline) expect(seen.coordination).toEqual({ unchecked: true });
        offline = true;
        expect(await apply(seen)).toMatchObject({ status: "stale_preview", nothing_changed: true, message: expect.stringContaining("could not be read") });
        offline = false;
        expect((await apply(seen)).status).toBe("saved");
      }
      const readsBoard = await preview("Roof from board", true);
      offline = true;
      expect(await agent.call("bim_model_summary", { model_id: "coord-mcp" })).toMatchObject({ coordination: { unchecked: true } });
      expect(await apply(readsBoard)).toMatchObject({
        status: "refused", nothing_changed: true, message: expect.stringMatching(/bim_run_script/),
      });
    } finally {
      request.mockRestore();
      await agent.close();
    }
  }, 60_000);

  it("does not report saved for a mixed writeback under explicit approval", async () => {
    const model = modelWithRtu();
    await models.seed({ ...model, modelId: "mixed", settings: { ...model.settings, coordinationPolicy: {
      assignments: "require_approval", dependencies: "auto", questionProposals: "auto", allowInferredNotices: true,
    } } });
    const agent = await connectAgent("ask", true, undefined, {
      runAnalyses: async () => [{ engine: "mock-energy", status: "completed", writebackCommands: [
        { type: "update_level", levelId: "Roof", name: "Analyzed" } as Command,
      ] }],
    });
    try {
      const script = (writeback: boolean) => ({ source: `
        import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: { ids: ["Roof"] }, run(ctx) {
          branches.claimWork(ctx, { summary: "Sizing", scope: { levelIds: ["Roof"] } });
          ${writeback ? 'ctx.analyze({ engine: "mock-energy", writeback: true });' : ""}
        } });` });
      const claim = await agent.call("bim_run_script", { model_id: "mixed", script: script(false) });
      expect(claim.approval).toBe("ask_every_time");
      const { args } = claim.apply_with as { args: Record<string, unknown> };
      // Apply must check the rerun too, even if the caller already has an approval request.
      const landed = await agent.call("bim_apply_output", { ...args, script: script(true) });
      expect(landed).toMatchObject({ status: "refused", nothing_changed: true, message: expect.stringMatching(/separate/i) });
      expect(agent.prompts()).toBe(0);
      expect(await agent.call("bim_apply_output", args)).toMatchObject({ status: "saved", kind: "coordination" });
      expect(agent.prompts()).toBe(1);
    } finally {
      await agent.close();
    }
  }, 60_000);

  it("checks analysis writebacks too, and withholds a kept answer once its source branch is closed to the reader", async () => {
    const inner = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    let hidden: string | undefined;
    let analyses = 0;
    const over: Partial<BimToolHost> = {
      withModel: (extra, args, read) => hidden && JSON.stringify(args).includes(hidden)
        ? Promise.reject(new Error("No access to this branch.")) : inner.withModel(extra, args, read),
      runAnalyses: async ({ dryRun }) => {
        if (!dryRun) analyses += 1;
        return [{ engine: "mock-energy", status: "completed", writebackCommands: [{ type: "update_level", levelId: "Roof", name: "Analyzed" } as Command] }];
      },
    };
    const agent = await connectAgent("auto", undefined, undefined, over);
    const run = (body: string, branch?: string, by = agent) => by.call("bim_run_script", {
      model_id: "coord-mcp", ...(branch ? { branch } : {}),
      script: { source: `import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({ kind: "layout", reads: { ids: ["rtu-3", "Roof"], partTypes: ["t-rtu"] }, run(ctx) { ${body} } });` },
    });
    const argsOf = (seen: Record<string, unknown>) => (seen.apply_with as { args: Record<string, unknown> }).args;
    const save = async (body: string, branch?: string) => {
      const args = argsOf(await run(body, branch));
      const saved = await agent.call("bim_apply_output", args);
      expect(saved.status).toBe("saved");
      return { args, saved };
    };
    const weigh = (weight: number) => save(`ctx.edit({ type: "set_parameters", id: "rtu-3", scope: "instance", values: { weight: ${weight} } });`, "Air");
    const analyze = 'ctx.analyze({ engine: "mock-energy", writeback: true });';
    const stale = { status: "stale_preview", nothing_changed: true };
    try {
      const air = await save('branches.create(ctx, { name: "Air" });');
      await save('branches.create(ctx, { name: "Frame" });');
      await save('branches.dependOn(ctx, { elementId: "rtu-3", fields: ["values.weight"], assumption: "Beams" });', "Frame");

      const before = argsOf(await run(analyze, "Frame"));
      await weigh(12100);
      expect(await agent.call("bim_apply_output", before)).toMatchObject(stale);
      const waiting = await connectAgent("ask", true, async () => { await weigh(12200); }, over);
      try {
        expect(await waiting.call("bim_apply_output", argsOf(await run(analyze, "Frame", waiting)))).toMatchObject(stale);
        expect(waiting.prompts()).toBe(1);
      } finally {
        await waiting.close();
      }
      expect(analyses).toBe(0);
      const changed = { changed_assumptions: expect.arrayContaining([expect.objectContaining({
        source_branch: "Air", changes: [{ field: "values.weight", previous: 10800, current: 12200 }],
      })]) };
      expect((await run(analyze, "Frame")).coordination).toMatchObject(changed);
      const mixed = await run(`branches.claimWork(ctx, { summary: "Sizing", scope: { levelIds: ["Roof"] } }); ${analyze}`, "Frame");
      expect(mixed).toMatchObject({
        status: "refused", nothing_changed: true, coordination: changed, message: expect.stringMatching(/separate/i),
      });
      expect(mixed).not.toHaveProperty("apply_with");
      const real = AgentSession.prototype.request;
      const request = jest.spyOn(AgentSession.prototype, "request").mockImplementation(function (this: AgentSession, message) {
        return message.type === "coordination_read" ? Promise.reject(new Error("board offline")) : real.call(this, message);
      });
      try {
        expect((await run(analyze, "Frame")).coordination).toEqual({ unchecked: true });
      } finally {
        request.mockRestore();
      }

      await save('branches.create(ctx, { name: "Late" });');
      const watched = await save('branches.dependOn(ctx, { elementId: "rtu-3", fields: ["values.weight"], assumption: "Curb" });', "Late");
      expect(JSON.stringify(watched.saved)).toContain("12200");
      const { args, saved } = await save('ctx.edit({ type: "update_level", levelId: "Roof", name: "Frame roof" });', "Frame");
      expect(JSON.stringify(saved)).toContain("12200");
      expect(await agent.call("bim_apply_output", args)).toMatchObject({ status: "saved" });
      hidden = (air.saved.branch as { id: string }).id;
      const leaks: string[] = [];
      for (const [name, again] of Object.entries({ same: args, askFirst: { ...args, ask_first: true }, watch: watched.args })) {
        if (/12200|Air/.test(JSON.stringify(await agent.call("bim_apply_output", again)))) leaks.push(name);
      }
      expect(leaks).toEqual([]);
    } finally {
      await agent.close();
      inner.dispose();
    }
  }, 60_000);
});
