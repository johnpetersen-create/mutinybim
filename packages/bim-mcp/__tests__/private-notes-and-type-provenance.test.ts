/**
 * @jest-environment node
 *
 * #275 on the seeded showcase, through the core tools:
 * 1. ctx.note's privateNote is saved in the model (on the run's change note).
 * 2. A script and the core reads never see a stored privateNote; the host
 *    (the model server's committed model) still has it.
 * 3. Strict provenance refuses an edit to a shared part type when a placed
 *    part of that type is governed by an active decision, unless the
 *    decision is superseded in the same run.
 */
import { RUNNER_CONTRACT } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { elementsOfKind, storybookIndex } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { cutTo, withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { createBimToolServer, LOCAL_SCHEMAS } from "../src/index";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer } from "../src/local/index";

installFirstPartyAddOns();

type JsonObject = Record<string, unknown>;

const RPZ_PRIVATE = "Owner hydrant flow test allows 12 psi RPZ loss margin";
const SUMMARY_PRIVATE = "Internal QA: private summary fixture";
const KINDS = ["part", "part_type", "run_segment", "run_fitting", "mep_system", "service_link", "view", "sheet", "viewport", "determination"];

async function callJson(client: Client, name: string, args: JsonObject): Promise<{ text: string; body: JsonObject }> {
  const result = await client.callTool({ name, arguments: args });
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.map((c) => (typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("\n");
  const first = content[0] as { text?: string } | undefined;
  return { text, body: JSON.parse(first?.text ?? "{}") as JsonObject };
}

function layoutScript(body: string, extraReads: JsonObject = {}): JsonObject {
  const reads = { levels: true, kinds: KINDS, ...extraReads };
  return {
    reads,
    source: `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: ${JSON.stringify(reads)},
  parameters: {},
  run(ctx) {
${body}
  },
});`,
  };
}

const freshShowcase = withShowcaseFixture();

// Compile the production runner once. Each script still gets a separate capped
// process, and each case keeps its own host, model, previews and note policy.
const runner = new LocalScriptRunner({ repoRoot: process.cwd(), limits: RUNNER_CONTRACT });
beforeAll(async () => {
  expect(await runner.availability()).toMatchObject({ ok: true });
});
afterAll(() => runner.dispose());

/** The cleanout and the pump the saving tests edit, and the decision that governs the pump. */
const EDITED = ["fco-1", "rp-1", "det-dhwr-basis"];

async function openShowcase(opts: { readonly includePrivateNotes?: boolean; readonly only?: readonly string[] } = {}) {
  const showcase = opts.only ? cutTo(freshShowcase(), opts.only) : freshShowcase();
  // The summary only lists the first eight decisions. Model-wide codes can push
  // both element notes off that page, so give a visible decision its own note.
  const [first] = storybookIndex(showcase, { limit: 1 }).entries;
  const record = first && showcase.elements[first.id];
  if (record?.kind !== "determination") throw new Error("Expected a Showcase decision in the summary");
  const noted = { ...record, determination: { ...record.determination, privateNote: SUMMARY_PRIVATE } };
  const models = startInMemoryModelServer();
  await models.seed({ ...showcase, elements: { ...showcase.elements, [record.id]: noted } });
  const host = createLocalHost({ runner, server: models, repoRoot: process.cwd(), approve: "auto", ...(opts.includePrivateNotes ? { includePrivateNotes: true } : {}) });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "private-notes-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    modelId: showcase.modelId,
    summaryDecisionId: record.id,
    client,
    models,
    close: async () => {
      host.dispose();
      await client.close();
      await models.close();
    },
  };
}

describe("#275 private notes and strict provenance through the core tools", () => {
  it("saves ctx.note's privateNote on the run's change note, and the agent's answers never show it", async () => {
    const env = await openShowcase({ only: EDITED });
    try {
      const { text: runText, body: run } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    ctx.edit({ type: "move_elements", ids: ["fco-1"], delta: { x: 0, y: -304.8 } });
    ctx.note({ publicNote: "Moved GCO-1 one foot south.", privateNote: "PRIVATE-275-NOTE: owner asked by phone" });
    ctx.label("Move GCO-1 south");`),
      });
      expect(run.status).toBe("previewed");
      expect(runText).not.toContain("PRIVATE-275-NOTE");
      const applyWith = run.apply_with as { args: JsonObject };
      const { text: applyText, body: applied } = await callJson(env.client, "bim_apply_output", applyWith.args);
      expect(applied.status).toBe("saved");
      expect(applyText).not.toContain("PRIVATE-275-NOTE");

      const head = await env.models.head(env.modelId);
      const notes = elementsOfKind(head?.elements ?? {}, "determination").filter((d) => d.determination.publicNote === "Moved GCO-1 one foot south.");
      expect(notes).toHaveLength(1);
      expect(notes[0]?.determination.key).toBe("script.change_note");
      expect(notes[0]?.determination.privateNote).toBe("PRIVATE-275-NOTE: owner asked by phone");
    } finally {
      await env.close();
    }
  });

  it("keeps a stored privateNote out of script reads and core reads, while the host's model keeps it", async () => {
    const env = await openShowcase();
    try {
      const { text: runText, body: run } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    const raw: any = ctx.model.get("det-rpz-selection");
    ctx.report("get", raw.determination.privateNote ?? null);
    ctx.report("has", "privateNote" in raw.determination);
    ctx.report("ofKind", JSON.stringify(ctx.model.ofKind("determination")).includes("Owner hydrant"));
    ctx.report("public", raw.determination.publicNote);`),
      });
      expect(run.status).toBe("reported");
      expect(runText).not.toContain(RPZ_PRIVATE);
      const reports = run.report as Array<{ label: string; value: unknown }>;
      expect(reports.find((r) => r.label === "get")?.value).toBeNull();
      expect(reports.find((r) => r.label === "has")?.value).toBe(false);
      expect(reports.find((r) => r.label === "ofKind")?.value).toBe(false);
      expect(String(reports.find((r) => r.label === "public")?.value)).toContain("IPC 608.15.2");

      for (const [tool, args] of [
        ["bim_model_summary", { model_id: env.modelId, questions: "all" }],
        ["bim_query_elements", { model_id: env.modelId, kinds: ["determination", "part"], limit: 500, why: true, if_removed: ["rpz-1"] }],
        ["bim_query_elements", { model_id: env.modelId, ids: ["det-rpz-selection", "rpz-1"], why: true }],
        ["bim_inspect_network", { model_id: env.modelId, element_id: "rpz-1" }],
        ["bim_validation_issues", { model_id: env.modelId }],
      ] as const) {
        const { text } = await callJson(env.client, tool, args as JsonObject);
        expect(`${tool}: ${text}`).not.toContain(RPZ_PRIVATE);
        expect(`${tool}: ${text}`).not.toContain(SUMMARY_PRIVATE);
        if (tool === "bim_model_summary") expect(text).toContain(env.summaryDecisionId);
      }

      // The host path: the model server's committed model still holds the note for people with access.
      const head = await env.models.head(env.modelId);
      const rpz = head?.elements["det-rpz-selection"];
      expect(rpz?.kind === "determination" ? rpz.determination.privateNote : undefined).toContain(RPZ_PRIVATE);
    } finally {
      await env.close();
    }
  });

  it("exposes stored privateNote to authorized scripts and core reads when the host opts in via includePrivateNotes: true", async () => {
    const env = await openShowcase({ includePrivateNotes: true });
    try {
      const { text: runText, body: run } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    const raw: any = ctx.model.get("det-rpz-selection");
    ctx.report("get", raw.determination.privateNote ?? null);
    ctx.report("storybook", ctx.decisions.storybook({ elementIds: ["rpz-1"] }).entries[0]?.privateNote ?? null);
    ctx.report("query", ctx.decisions.query({ elementIds: ["rpz-1"] })[0]?.privateNote ?? null);`),
      });
      expect(run.status).toBe("reported");
      expect(runText).toContain(RPZ_PRIVATE);
      const reports = run.report as Array<{ label: string; value: unknown }>;
      expect(String(reports.find((r) => r.label === "get")?.value)).toContain(RPZ_PRIVATE);
      expect(String(reports.find((r) => r.label === "storybook")?.value)).toContain(RPZ_PRIVATE);
      expect(String(reports.find((r) => r.label === "query")?.value)).toContain(RPZ_PRIVATE);

      const { body: summary } = await callJson(env.client, "bim_model_summary", { model_id: env.modelId });
      expect(summary.provenance).toMatchObject({
        entries: expect.arrayContaining([expect.objectContaining({ id: env.summaryDecisionId, privateNote: SUMMARY_PRIVATE })]),
      });
    } finally {
      await env.close();
    }
  });

  it("refuses a type edit on a governed part under strict provenance and leaves the model untouched", async () => {
    const env = await openShowcase();
    try {
      const before = await env.models.head(env.modelId);
      const rp1 = before?.elements["rp-1"];
      const typeId = rp1?.kind === "part" ? rp1.typeId : "";
      expect(typeId).not.toBe("");

      const { body: stopped } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    ctx.edit({ type: "set_parameters", id: "rp-1", scope: "type", values: { pump_rated_gpm: 3, pump_rated_head_ft: 15 } });
    ctx.note({ publicNote: "RP-1 rated duty set to 3 GPM at 15 ft head." });`),
      });
      expect(stopped.status).toBe("stopped");
      const blocking = stopped.blocking_decisions as Array<{ id: string; subjectId: string }>;
      expect(blocking.some((d) => d.id === "det-dhwr-basis" && d.subjectId === "rp-1")).toBe(true);
      expect((await env.models.head(env.modelId))?.revision).toBe(before?.revision);
    } finally {
      await env.close();
    }
  });

  it("lands the governed type edit only when its decision is superseded in the same script", async () => {
    const env = await openShowcase({ only: EDITED });
    try {
      const before = await env.models.head(env.modelId);
      const rp1 = before?.elements["rp-1"];
      const typeId = rp1?.kind === "part" ? rp1.typeId : "";
      expect(typeId).not.toBe("");
      const active = before?.elements["det-dhwr-basis"];
      expect(active?.kind === "determination" ? active.determination.status : undefined).toBe("recorded");

      const { body: run } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    ctx.decisions.supersede({ determinationId: "det-dhwr-basis", value: "3 GPM @ 15 ft HD (Inline Bronze RP-1)", reasoning: "Loop re-balanced.", publicNote: "RP-1 re-rated to 3 GPM at 15 ft head.", decidedBy: "K. Engineer, PE" });
    ctx.edit({ type: "set_parameters", id: "rp-1", scope: "type", values: { pump_rated_gpm: 3, pump_rated_head_ft: 15 } });
    ctx.label("Re-rate RP-1");`),
      });
      expect(run.status).toBe("previewed");
      const { body: applied } = await callJson(env.client, "bim_apply_output", (run.apply_with as { args: JsonObject }).args);
      expect(applied.status).toBe("saved");
      const after = await env.models.head(env.modelId);
      const type = after?.elements[typeId];
      expect(type?.kind === "part_type" ? type.definition.typeValues.pump_rated_gpm : undefined).toBe(3);
      const basis = after?.elements["det-dhwr-basis"];
      expect(basis?.kind === "determination" ? basis.determination.status : undefined).toBe("superseded");
    } finally {
      await env.close();
    }
  });

  it("SH-25: a shared-only script drafts from the outside view even where the host would give it private notes", async () => {
    const env = await openShowcase({ includePrivateNotes: true });
    try {
      const { text: runText, body: run } = await callJson(env.client, "bim_run_script", {
        model_id: env.modelId,
        script: layoutScript(`    const raw: any = ctx.model.get("det-rpz-selection");
    ctx.report("get", raw.determination.privateNote ?? null);
    ctx.report("storybook", ctx.decisions.storybook({ elementIds: ["rpz-1"], includePrivateNotes: true }).entries[0]?.privateNote ?? null);
    ctx.report("query", ctx.decisions.query({ elementIds: ["rpz-1"], includePrivateNotes: true })[0]?.privateNote ?? null);
    ctx.report("withheld", documents.audienceWithheld(ctx).notes);
    ctx.report("public", raw.determination.publicNote);`, { sharedOnly: true }),
      });
      expect(run.status).toBe("reported");
      expect(runText).not.toContain(RPZ_PRIVATE);
      const reports = run.report as Array<{ label: string; value: unknown }>;
      expect(reports.find((r) => r.label === "get")?.value).toBeNull();
      expect(reports.find((r) => r.label === "storybook")?.value).toBeNull();
      expect(reports.find((r) => r.label === "query")?.value).toBeNull();
      // The script still learns, by count only, that the outside view leaves notes out.
      expect(reports.find((r) => r.label === "withheld")?.value).toEqual(expect.any(Number));
      expect(Number(reports.find((r) => r.label === "withheld")?.value)).toBeGreaterThan(0);
      expect(String(reports.find((r) => r.label === "public")?.value)).toContain("IPC 608.15.2");
      // Shared-only narrows the script alone: the same host still gives the person's own reads the note.
      const { text: summaryText } = await callJson(env.client, "bim_model_summary", { model_id: env.modelId });
      expect(summaryText).toContain("Internal QA:");
    } finally {
      await env.close();
    }
  });

  it("SH-25: the shared-only-draft example runs as sent, with the reads it declares, and drafts without the private note", async () => {
    const env = await openShowcase({ includePrivateNotes: true });
    try {
      const source = KIT_EXAMPLE_SOURCES["shared-only-draft"] ?? "";
      const allTexts: string[] = [];
      let start: number | null = 0;
      for (let guard = 0; start !== null && guard < 10; guard += 1) {
        const { text, body: run } = await callJson(env.client, "bim_run_script", {
          model_id: env.modelId,
          script: { source },
          ...(start > 0 ? { values: { start } } : {}),
        });
        expect(run.status).toBe("reported");
        expect(text).not.toContain(RPZ_PRIVATE);
        allTexts.push(text);
        const reports = run.report as Array<{ label: string; value: unknown }>;
        expect(Number(reports.find((r) => r.label === "Private notes this draft could not see")?.value)).toBeGreaterThan(0);
        expect(reports.find((r) => r.label === "Private notes in the draft")?.value).toBe(0);
        const page = reports.find((r) => r.label === "Draft page")?.value as { next?: number | null } | undefined;
        start = typeof page?.next === "number" && page.next > start ? page.next : null;
      }
      expect(allTexts.join("\n")).toContain("IPC 608.15.2");
    } finally {
      await env.close();
    }
  }, 60_000);
});
