/**
 * @jest-environment node
 *
 * A large apply answers in a few KB. A script that drew 580 elements in one
 * step used to answer with ~30 KB: every id in `changedIds`, every id again
 * in `message`, then the whole step-by-step `summary` twice. The answer now
 * names the first ids, counts the rest, and folds repeated summary lines,
 * while an edit within the caps answers exactly as before.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asConnectionId, type ElementId } from "@permitzip/bim-kernel";
import { sliceModel } from "@permitzip/bim-script";
import { actionReceipt, reviewInput, withActionResult } from "../src/scripts/action-receipt";
import type { AgentEditResult } from "@permitzip/bim-sync";
import {
  LOCAL_SCHEMAS,
  MAX_CHANGED_IDS,
  MAX_SUMMARY_LINES,
  MAX_SUMMARY_LINE_CHARS,
  text,
  MESSAGE_CHANGED_IDS,
  compactSummary,
  createBimToolServer,
  describeEditResult,
  editResultBody,
  stringifyToolJson,
  withRefusalShape,
} from "../src";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "../src/local";

type Body = Record<string, unknown>;
const REPO_ROOT = resolve(__dirname, "../../..");
/** "A few KB": the whole answer an agent reads for a 600-element apply. */
const ANSWER_BUDGET_CHARS = 4_000;

it("keeps small answers indented and preserves every field when whitespace alone would exceed the budget", () => {
  const reply = { coverage: { whole_model: false, limited_by: ["level", "partial read"] } };
  const compact = JSON.stringify(reply);
  const indented = JSON.stringify(reply, null, 2);
  expect(stringifyToolJson(reply, indented.length)).toBe(indented);
  expect(stringifyToolJson(reply, indented.length - 1)).toBe(compact);
});

const ids = (n: number) => Array.from({ length: n }, (_, i) => `wall-3f2a9c-${i + 1}` as ElementId);
const drewLines = (n: number) =>
  Array.from({ length: n }, (_, i) => `Drew ${4 + (i % 35)} walls on Level ${1 + (i % 6)}, closed`);

function saved(changedIds: readonly ElementId[], summary?: readonly string[]): AgentEditResult {
  return { status: "saved", revision: 2, rebased: false, changedIds, ...(summary ? { summary } : {}) };
}

describe("editResultBody: a large apply answers in a few KB with the true counts", () => {
  it("a saved change that couldn't be read back is never called nothing", () => {
    const body = editResultBody({ ...saved([]), changesUnread: true } as AgentEditResult, "demo");
    expect(body.message).toBe("Saved as Rev 2. What it changed couldn't be read back. Read the model before sending this again.");
  });

  it("reports confirmed settings and connection changes even when there are no changed element IDs", () => {
    const edge = asConnectionId("edge-1");
    const writes = { coverage: "whole-model", updatedIds: [], removedIds: [], addedConnectionIds: [], removedConnectionIds: [], modelSettingsChanged: false } as const;
    for (const [confirmedWrites, message] of [
      [{ ...writes, modelSettingsChanged: true }, "Model settings changed."],
      [{ ...writes, addedConnectionIds: [edge] }, "Connections changed."],
      [{ ...writes, removedConnectionIds: [edge] }, "Connections changed."],
      [{ ...writes, modelSettingsChanged: true, removedConnectionIds: [edge] }, "Model settings and connections changed."],
    ] as const) {
      const result: AgentEditResult = { status: "saved", revision: 2, rebased: false, changedIds: [], confirmedWrites };
      expect(editResultBody(result, "demo")).toMatchObject({ changedIds: [], confirmedWrites, message: `Saved as Rev 2. ${message}` });
      expect(describeEditResult(result)).toBe(`Saved as Rev 2. ${message}`);
    }
  });

  it("keeps a units-only summary without claiming that the save changed nothing", () => {
    const result = saved([], ["Use metric length messages"]);
    expect(editResultBody(result, "demo").message).toBe("Saved as Rev 2. No changed element IDs were reported. Use metric length messages.");
  });

  it("a small apply answers exactly as before", () => {
    const body = editResultBody(saved(["wall-1", "wall-2"] as ElementId[], ["Add walls: 1 step", "Drew 2 walls on Level 1"]), "demo");
    expect(body).toEqual({
      status: "saved",
      revision: 2,
      rebased: false,
      changedIds: ["wall-1", "wall-2"],
      summary: ["Add walls: 1 step", "Drew 2 walls on Level 1"],
      message: "Saved as Rev 2. Changed: wall-1, wall-2. Add walls: 1 step. Drew 2 walls on Level 1.",
      model_id: "demo",
    });
  });

  it("an apply of exactly the caps is not cut", () => {
    const body = editResultBody(saved(ids(MAX_CHANGED_IDS), drewLines(12)), "demo") as Body;
    expect(body.changedIds).toHaveLength(MAX_CHANGED_IDS);
    expect(body).not.toHaveProperty("changedIdCount");
    expect(body.summary).toEqual(drewLines(12));
    expect(body).not.toHaveProperty("summaryLineCount");
  });

  it("600 creates and distinct step counts: no implied ranges or invented combinations", () => {
    const all = ids(600);
    const summary = ["Site model: 125 steps", ...drewLines(125)];
    const body = editResultBody(saved(all, summary), "demo") as Body;
    const answer = stringifyToolJson(body);
    expect(answer.length).toBeLessThan(ANSWER_BUDGET_CHARS);

    // Same field, same type, the first ids; the true total beside it.
    expect(body.changedIds).toEqual(all.slice(0, MAX_CHANGED_IDS));
    expect(body.changedIdCount).toBe(600);
    expect(body.changedIdsTruncated).toBe(true);
    expect(body.changed_ids_hint).toEqual(expect.stringContaining("bim_query_elements"));

    // The message names ten ids, counts the rest, and does not repeat the summary.
    const message = String(body.message);
    expect(message).toContain(`Changed: ${all.slice(0, MESSAGE_CHANGED_IDS).join(", ")} … and 590 more (600 in all).`);
    expect(message).not.toContain(all[MESSAGE_CHANGED_IDS] as string);
    expect(message).not.toContain("Drew ");
    expect(message.length).toBeLessThan(600);

    // All 125 count/level pairs differ. Preserve their exact associations.
    expect(body.summaryLineCount).toBe(126);
    expect(body.summaryTruncated).toBe(true);
    expect(body.summary).toEqual([...summary.slice(0, 19), "… and 107 more different lines"]);
  });

  it("groups only identical text, including numbers with leading zeroes and large integer ids", () => {
    const distinct = ["01", "1", "9007199254740992", "9007199254740993"].map((id) => `Edited record ${id}`);
    const many = [...distinct, ...Array<string>(10).fill("Edited record 3")];
    expect(compactSummary(many)).toEqual([...distinct, "Edited record 3 ×10"]);
    expect(editResultBody(saved([], many), "demo")).not.toHaveProperty("summaryTruncated");
  });

  it("does not invent a summary for an empty edit or leak the tail of one long line through the message", () => {
    for (const summary of [undefined, []]) {
      const answer = editResultBody(saved([], summary), "demo");
      expect(answer.message).toBe("Saved as Rev 2. No changed element IDs were reported.");
      expect(answer).not.toHaveProperty("summaryLineCount");
    }
    const prefix = "x".repeat(MAX_SUMMARY_LINE_CHARS - 2);
    const line = prefix + "🔎";
    expect(compactSummary([line])).toEqual([line]);
    for (const n of [1, 12, 13]) {
      const answer = editResultBody(saved([], Array<string>(n).fill(line + "omitted tail")), "demo") as Body;
      expect(answer).toMatchObject({ summaryLineCount: n, summaryTruncated: true });
      expect(JSON.stringify(answer)).not.toContain("omitted tail");
      expect(answer.message).toContain("truncated");
      for (const item of answer.summary as string[]) {
        expect(item.length).toBeLessThanOrEqual(MAX_SUMMARY_LINE_CHARS);
        expect(item).not.toMatch(/[\ud800-\udbff]…/);
      }
      if (n === 13) expect((answer.summary as string[])[0]).toMatch(/… ×13$/);
    }
  });

  it("counts distinct ids in first-seen order and keeps the branch, snapshot and open-issue warning", () => {
    const list = ids(51);
    const repeated = [...ids(50), ...list];
    const answer = editResultBody({ status: "saved", revision: 2, changedIds: repeated, rebased: true,
      savedSnapshot: { modelId: "demo~abc" }, openIssues: [{ code: "prior", message: "Prior issue", elementIds: list }] }, "demo~abc");
    expect(answer).toMatchObject({ changedIds: ids(50), changedIdCount: 51, changedIdsTruncated: true,
      model_id: "demo~abc", open_issues: 1, save_receipt: { model_id: "demo~abc", committed_revision: 2 } });
    expect(answer.message).toContain("41 more (51 in all)");
    expect(answer.message).toContain("Prior issue");
    expect(answer.message).toContain("applied on top of newer changes");
    expect(withRefusalShape({ status: "refused", element_ids: repeated })).toMatchObject({ elementIdCount: 51, element_ids: ids(50) });
    expect(withRefusalShape(editResultBody({ status: "conflict", message: "Changed", elementIds: repeated, withActor: null,
      withRevision: 2, latestRevision: 3 }, "demo"))).toMatchObject({ elementIdCount: 51, element_ids: ids(50) });
  });

  it("preserves reviewed write totals in the receipt without restoring a truncated line", () => {
    const model = starterModel("demo");
    const input = reviewInput({ project_id: "local" }, "hash", {}, sliceModel(model, {}));
    const receipt = actionReceipt(input, { kind: "edits", label: "Test", steps: 1, batches: [] }, "result",
      { creates: 0, edits: 61, deletes: 51, changedIds: ids(112) }, "staged");
    const body = editResultBody({ status: "saved", revision: model.revision + 1, rebased: false,
      changedIds: ids(112), summary: ["x".repeat(400) + "omitted tail"],
      confirmedWrites: { coverage: "visible-slice", updatedIds: [...ids(61), ...ids(61)], removedIds: ids(112).slice(61),
        addedConnectionIds: ids(59).map(asConnectionId), removedConnectionIds: ids(112).slice(59).map(asConnectionId),
        modelSettingsChanged: false } }, "demo");
    const result = textOf(withActionResult(text(body), receipt));
    expect(result).not.toContain("omitted tail");
    expect(JSON.parse(result)).toMatchObject({ summaryTruncated: true, action_receipt: { status: "applied", actual: {
      writes: { coverage: "visible-slice", updated: { count: 61, ids: ids(30) }, removed: { count: 51, ids: ids(112).slice(61, 91) },
        added_connections: { count: 59, ids: ids(30) }, removed_connections: { count: 53, ids: ids(112).slice(59, 89) } },
    } } });
  });

  it("a summary of many different lines is capped with a count", () => {
    const different = Array.from({ length: 60 }, (_, i) => `Placed door type ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? String.fromCharCode(65 + Math.floor(i / 26)) : ""}`);
    const folded = compactSummary(different);
    expect(folded).toHaveLength(MAX_SUMMARY_LINES);
    expect(folded.at(-1)).toBe(`… and ${60 - (MAX_SUMMARY_LINES - 1)} more different lines`);
  });

  it("numbers inside ids are not folded", () => {
    const lines = Array.from({ length: 13 }, (_, i) => `Drew wall wall-a1-${i + 1} on Level 1`);
    expect(compactSummary(lines)).toEqual(lines);
  });

  it("a refusal or conflict naming many elements lists the first ones and counts them all", () => {
    const refused = editResultBody({ status: "refused", code: "overlap", message: "Walls overlap", elementIds: ids(600), latestRevision: 2 }, "demo");
    const answer = JSON.parse(stringifyToolJson(withRefusalShape(refused))) as Body;
    expect(answer.element_ids).toEqual(ids(MAX_CHANGED_IDS));
    expect(answer.elementIdCount).toBe(600);
    expect(JSON.stringify(answer).length).toBeLessThan(ANSWER_BUDGET_CHARS);
    const few = editResultBody({ status: "conflict", message: "Changed by someone else", elementIds: ids(2), withActor: null, withRevision: 3, latestRevision: 3 }, "demo") as Body;
    expect(few.elementIds).toEqual(ids(2));
    expect(few).not.toHaveProperty("elementIdCount");
  });

  it("observed writes are capped with their true counts", () => {
    const result: AgentEditResult = {
      ...(saved(ids(600)) as Extract<AgentEditResult, { status: "saved" }>),
      confirmedWrites: { coverage: "whole-model", updatedIds: ids(600), removedIds: [], addedConnectionIds: [], removedConnectionIds: [], modelSettingsChanged: false },
    };
    const writes = (editResultBody(result, "demo") as Body).confirmedWrites as Body;
    expect(writes.updatedIds).toHaveLength(MAX_CHANGED_IDS);
    expect(writes.updatedIdsCount).toBe(600);
    expect(writes.removedIds).toEqual([]);
    expect(writes).not.toHaveProperty("removedIdsCount");
  });
});

/** 150 closed rooms of 3, 4 and 5 walls, far apart: 600 walls in one undo step. */
const SITE_SCRIPT = [
  'import { defineScript } from "@permitzip/bim-script";',
  "export default defineScript({",
  '  kind: "layout",',
  "  reads: { levels: true },",
  "  parameters: {},",
  "  run(ctx) {",
  '    ctx.label("Draw 150 rooms");',
  "    for (let i = 0; i < 150; i++) {",
  "      const sides = 3 + (i % 3);",
  "      const cx = (i % 15) * 20000;",
  "      const cy = Math.floor(i / 15) * 20000;",
  "      const points = Array.from({ length: sides }, (_, k) => ({",
  "        x: Math.round(cx + 5000 * Math.cos((2 * Math.PI * k) / sides)),",
  "        y: Math.round(cy + 5000 * Math.sin((2 * Math.PI * k) / sides)),",
  "      }));",
  '      ctx.edit({ type: "create_elements", idPrefix: `room-${i}-wall`, kind: "wall", levelId: "level-1", size: { thicknessMm: 200, heightMm: 3000 }, points, closed: true });',
  "    }",
  "  },",
  "});",
  "",
].join("\n");

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content[0]?.text ?? "";
}

describe("bim_run_script and bim_apply_output: 600 walls in one step answer in a few KB", () => {
  let models: LocalModelServer;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
  });
  afterAll(() => models.close());

  it("saves a units-only script without reporting that nothing changed", async () => {
    const initial = starterModel("units");
    await models.seed({ ...initial, settings: { ...initial.settings, unitSystem: "imperial" } });
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "unit-change", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const source = [
        'import { building, defineScript } from "@permitzip/bim-script";',
        'export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {},',
        '  run(ctx) { ctx.label("Switch to metric units"); building.setUnitSystem(ctx, "metric"); },',
        '});',
      ].join("\n");
      const preview = JSON.parse(textOf(await client.callTool({ name: "bim_run_script", arguments: { model_id: "units", script: { source, reads: { levels: true } } } }))) as Body;
      expect(preview).toMatchObject({ status: "previewed" });
      expect((await models.head("units"))?.settings.unitSystem).toBe("imperial");
      const apply = preview.apply_with as { tool: string; args: Body };
      const result = JSON.parse(textOf(await client.callTool({ name: apply.tool, arguments: apply.args }))) as Body;
      expect((await models.head("units"))?.settings.unitSystem).toBe("metric");
      expect(result).toMatchObject({ status: "saved", changedIds: [] });
      expect(result.message).not.toContain("Changed: nothing");
    } finally {
      await client.close();
    }
  }, 180_000);

  it("previews and applies 600 walls with short answers and true counts", async () => {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "large-apply", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    try {
      const previewText = textOf(await client.callTool({ name: "bim_run_script", arguments: { model_id: "demo", script: { source: SITE_SCRIPT, reads: { levels: true } } } }));
      const preview = JSON.parse(previewText) as Body;
      expect(preview).toMatchObject({ status: "previewed", steps: 150, changes: { creates: 600, edits: 0, deletes: 0 } });
      // The preview counts the changes; it never lists them.
      expect(previewText.length).toBeLessThan(ANSWER_BUDGET_CHARS);

      const applyWith = preview.apply_with as { tool: string; args: Body };
      const appliedText = textOf(await client.callTool({ name: applyWith.tool, arguments: applyWith.args }));
      const applied = JSON.parse(appliedText) as Body;
      expect(applied).toMatchObject({ status: "saved", changedIdCount: 600, changedIdsTruncated: true, summaryLineCount: 151 });
      expect(applied.changedIds).toHaveLength(MAX_CHANGED_IDS);
      expect(applied.summary).toEqual([
        "Draw 150 rooms: 150 steps",
        "Drew 3 walls on Level 1, closed ×50",
        "Drew 4 walls on Level 1, closed ×50",
        "Drew 5 walls on Level 1, closed ×50",
      ]);
      expect(String(applied.message)).toContain("… and 590 more (600 in all).");
      expect(appliedText.length).toBeLessThan(ANSWER_BUDGET_CHARS);

      const head = await models.head("demo");
      expect(Object.values(head?.elements ?? {}).filter((e) => e.kind === "wall")).toHaveLength(600);
    } finally {
      await client.close();
    }
  }, 180_000);
});

describe("a save's changes that have no element id", () => {
  const change = (more: object) => editResultBody({ ...saved([]), ...more } as Parameters<typeof editResultBody>[0], "demo");

  it("names changed settings and counts connections, and keeps the rebase", () => {
    expect(change({ changedSettings: ["unitSystem"] }).message).toBe("Saved as Rev 2. Changed: model settings (unitSystem).");
    expect(change({ changedConnections: { made: 1, cut: 2 }, rebased: true })).toMatchObject({
      message: "Saved as Rev 2 (applied on top of newer changes that did not overlap). Changed: 1 connection made; 2 connections cut.",
      changedConnections: { made: 1, cut: 2 }, rebased: true,
    });
  });
});
