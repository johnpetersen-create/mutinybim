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
import { CORE_TOOL_BUDGET, LOCAL_SCHEMAS, createBimToolServer, elicitationApproval, type ApprovalGate } from "../src";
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

  async function connectAgent(approve: "ask" | "auto", elicitAccept?: boolean) {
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
                  return elicitAccept ? "approved" : "declined";
                },
              });
            },
          }
        : undefined;
    const host = customGate ? { ...local, approvals: customGate } : local;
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
      const claimAndDepSource = `
        import { branches, defineScript } from "@permitzip/bim-script";
        export default defineScript({
          kind: "layout",
          reads: { coordination: true },
          run(ctx) {
            branches.claimWork(ctx, { summary: "Sizing roof framing for RTU-3", scope: { disciplines: ["structure"], levelIds: ["Roof"] } });
            branches.dependOn(ctx, { elementId: "rtu-3", fields: ["values.weight"], assumption: "Roof beams sized for 10,800 lb" });
          },
        });
      `;
      const claimPrev = await agentAsk.call("bim_run_script", { model_id: "coord-mcp", branch: "Structural", script: { source: claimAndDepSource } });
      expect(claimPrev.status).toBe("previewed");
      expect(claimPrev.lands_without_approval).toBe(true);
      const claimApply = await agentAsk.call("bim_apply_output", (claimPrev.apply_with as { args: Record<string, unknown> }).args);
      expect(claimApply.status).toBe("saved");
      expect(claimApply.model_revision_unchanged).toBe(true);
      expect(agentAsk.prompts()).toBe(0);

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

      // Apply the RTU-3 weight change on Mechanical
      const rtuApplied = await agentAutoNoElicit.call("bim_apply_output", (rtuPrev.apply_with as { args: Record<string, unknown> }).args);
      expect(rtuApplied.status).toBe("saved");
      await new Promise((r) => setTimeout(r, 30));

      // 5. Structural summary automatically surfaces the unread weight change notice!
      const structSummary = await agentAsk.call("bim_model_summary", { model_id: "coord-mcp", branch: "Structural" });
      const sumCoord = structSummary.coordination as { unread_notices_count?: number; unread_notices?: { element_id?: string }[] };
      expect(sumCoord?.unread_notices_count).toBeGreaterThanOrEqual(1);
      expect(sumCoord?.unread_notices?.some((n) => n.element_id === "rtu-3")).toBe(true);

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
});
