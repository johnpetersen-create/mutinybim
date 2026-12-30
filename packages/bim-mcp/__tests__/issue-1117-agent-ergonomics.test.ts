/**
 * @jest-environment node
 *
 * Two things that slowed a long agent session on a large model (#1117):
 *
 * 1. `bim_script_reference({ namespace, search })` answered with the whole
 *    namespace when the search repeated the namespace's own word, and `grep`
 *    without a script only said to pass a `script_id`.
 * 2. A `bim_run_script` preview repeated every impacted decision in full, twice
 *    (`decision_impacts` and `governance_notices`), on every call. It now
 *    carries their counts and ids; a script reads them whole on request
 *    (`ctx.model.get`). No tool argument is added: the core tool schema
 *    is at its size cap.
 *
 * The approval rule is not touched here: the control at the end pins that a
 * preview of more than 50 changes still asks every time.
 */
import { DEFAULT_DECISION_IMPACT_LIMIT, executeCommand, withUpgradePolicy } from "@permitzip/bim-kernel";
import { compactDecisionImpacts, compactGovernance, fullGovernance } from "../src/scripts/governance-summary";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { createBimToolServer, LOCAL_SCHEMAS, type ScriptApprovalPolicy } from "../src/index";
import { createLocalHost, LOCAL_RUNS_WHERE, startInMemoryModelServer, starterModel } from "../src/local/index";
import {
  SESSION_APPROVAL_MAX_BRANCH_CREATES_CAP,
  SESSION_APPROVAL_MAX_CHANGES,
  SESSION_APPROVAL_MAX_ROUTING_CHANGES,
  scriptApprovalTier,
} from "../src/scripts/tier";

installFirstPartyAddOns();

type JsonObject = Record<string, unknown>;

async function call(client: Client, name: string, args: JsonObject): Promise<{ text: string; body: JsonObject; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0] as { type?: string; text?: string } | undefined;
  const text = typeof first?.text === "string" ? first.text : "";
  const body = text.trimStart().startsWith("{") ? (JSON.parse(text) as JsonObject) : {};
  return { text, body, isError: result.isError === true };
}

// A slow apply can return a receipt before the save. Reusing exactly the
// approved arguments joins that same call. Only its final result can pass.
async function apply(client: Client, args: JsonObject) {
  const first = await call(client, "bim_apply_output", args);
  if (first.body.status !== "pending") return first;
  expect(first.body.apply_id).toEqual(expect.any(String));
  const next = await call(client, "bim_apply_output", args);
  if (next.body.status === "pending") expect(next.body.apply_id).toBe(first.body.apply_id);
  return next;
}

const KINDS = ["part", "part_type", "run_segment", "run_fitting", "mep_system", "service_link", "view", "sheet", "viewport", "determination"];
const MANY = 40;

/** Records MANY more decisions on RPZ-1 (next to Showcase's own), then edits RPZ-1's mark: every one of them is impacted. */
const recordMany = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ${JSON.stringify(KINDS)} },
  parameters: {},
  run(ctx) {
    for (let i = 0; i < ${MANY}; i += 1) {
      ctx.decisions.record({ determinationId: "det-many-" + i, subject: { kind: "element", id: "rpz-1" }, key: "demo_basis_" + i, value: "basis " + i,
        title: "RPZ-1 demo basis " + i, reasoning: "Synthetic decision " + i + " for the preview size check.",
        publicNote: "Synthetic public note " + i + " that a full preview repeats for each decision.", decidedBy: "Test Engineer" });
    }
    ctx.note({ publicNote: "Record synthetic decisions on RPZ-1." });
    ctx.label("Record many decisions");
  },
});`;

const editRpz = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ${JSON.stringify(KINDS)} },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "set_parameters", id: "rpz-1", scope: "instance", values: { room: "MEP / Electrical 101 (reviewed)" } });
    ctx.note({ publicNote: "Reworded RPZ-1's room value." });
    ctx.label("Reword RPZ-1 room");
  },
});`;

describe("agent ergonomics on a large model (#1117)", () => {
  // Each test starts its own model server from the same immutable snapshot.
  const seed = createShowcaseDemoModel();

  /** Showcase ships with strict provenance on (a decision blocks the edit); `advisory` turns it off, as a new model has it: decisions then advise in the preview. */
  async function open(provenance: "strict" | "advisory" = "strict", snapshot = seed) {
    const models = startInMemoryModelServer();
    const showcase = provenance === "strict" ? snapshot : { ...snapshot, settings: { ...snapshot.settings, strictProvenance: false } };
    await models.seed(showcase);
    const host = createLocalHost({ server: models, repoRoot: process.cwd(), approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "issue-1117", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return { modelId: showcase.modelId, client, close: async () => { host.dispose(); await client.close(); await models.close(); } };
  }

  describe("bim_script_reference", () => {
    it("namespace + search narrows to the matching entries, even when the search says the namespace's word", async () => {
      const env = await open();
      try {
        const whole = await call(env.client, "bim_script_reference", { namespace: "routes" });
        const narrowed = await call(env.client, "bim_script_reference", { namespace: "routes", search: "route a drain" });
        const all = whole.body.functions as { name: string }[];
        const hits = narrowed.body.functions as { name: string; signature?: string; example?: string }[];
        let offset = narrowed.body.next_offset;
        while (typeof offset === "number") {
          const next = await call(env.client, "bim_script_reference", { namespace: "routes", search: "route a drain", offset });
          hits.push(...next.body.functions as typeof hits);
          const after = next.body.next_offset;
          expect(after === undefined || (typeof after === "number" && after > offset)).toBe(true);
          offset = after;
        }
        expect(new Set(hits.map((h) => h.name)).size).toBe(hits.length);
        expect(hits.map((h) => h.name)).toContain("routes.setBranchSystem");
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.length).toBeLessThan(all.length);
        expect(narrowed.body.matched).toBe(hits.length);
        expect(narrowed.body.total).toBe(all.length);
        expect(hits.every((h) => typeof h.signature === "string" && typeof h.example === "string")).toBe(true);
      } finally {
        await env.close();
      }
    }, 120_000);

    it("a namespace search with no match says so and says what to try", async () => {
      const env = await open();
      try {
        const none = await call(env.client, "bim_script_reference", { namespace: "routes", search: "zzzqqx" });
        expect(none.body.functions).toEqual([]);
        expect(String(none.body.message)).toContain('Nothing in routes matches "zzzqqx"');
        expect(String(none.body.message)).toContain("bim_script_reference({ search");

        // A recipe can match even if no function does. Do not describe that response as empty.
        const recipe = await call(env.client, "bim_script_reference", { namespace: "ctx", search: "Rooftop" });
        expect(recipe.body.matched).toBe(0);
        expect(recipe.body.recipes).toContainEqual(expect.objectContaining({ name: "Rooftop unit" }));
        expect(recipe.body.message).toBeUndefined();
      } finally {
        await env.close();
      }
    }, 120_000);

    it("grep without a script says what grep reads and what to pass to search the reference", async () => {
      const env = await open();
      try {
        const alone = await call(env.client, "bim_script_reference", { grep: "drain" });
        expect(alone.isError).toBe(true);
        expect(alone.text).toContain("search");
        expect(alone.text).toContain('{ search: "drain" }');
        expect(alone.text).toContain("script_id");
        // With a lookup, grep was ignored without a word; the answer now says so and how to narrow.
        const withNamespace = await call(env.client, "bim_script_reference", { namespace: "routes", grep: "drain" });
        expect(withNamespace.isError).toBe(false);
        expect((withNamespace.body.functions as unknown[]).length).toBeGreaterThan(0);
        expect(String(withNamespace.body.note)).toContain('{ namespace: "routes", search: "drain" }');
        const quoted = 'valve "A"';
        const hint = await call(env.client, "bim_script_reference", { grep: quoted });
        expect(hint.text).toContain(`{ search: ${JSON.stringify(quoted)} }`);
        const scoped = await call(env.client, "bim_script_reference", { namespace: "routes", grep: quoted });
        expect(scoped.body.note).toContain(`{ namespace: "routes", search: ${JSON.stringify(quoted)} }`);
        // Control: a lookup without grep carries no note.
        const plain = await call(env.client, "bim_script_reference", { namespace: "routes", search: "drain" });
        expect(plain.body.note).toBeUndefined();
      } finally {
        await env.close();
      }
    }, 120_000);
  });

  describe("bim_run_script preview", () => {
    it("lists impacted decisions by count and id, a script reads them whole on request, and the preview applies", async () => {
      const env = await open("advisory");
      try {
        const seeded = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads: { levels: true, kinds: KINDS }, source: recordMany } });
        expect(seeded.body.status).toBe("previewed");
        const seededApply = await apply(env.client, (seeded.body.apply_with as { args: JsonObject }).args);
        expect(seededApply.body.status).toBe("saved");

        const preview = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads: { levels: true, kinds: KINDS }, source: editRpz } });
        expect(preview.body.status).toBe("previewed");

        // A missing client layout stays explicit without repeating the empty model summary.
        expect(preview.body.client_review).toEqual({ coverage: "no_layout_record" });

        // Counts and every id, the first ten not-superseded by title, no notes; and how to read the detail.
        expect(preview.body.decision_impacts).toBeUndefined();
        expect(preview.body.governance_notices).toBeUndefined();
        const governance = preview.body.governance as { decisions: { total: number; not_superseded: number; superseded: number; not_superseded_ids: string[]; superseded_ids: string[]; subject_ids: string[] }; full_with: string };
        expect(governance.decisions.total).toBeGreaterThan(MANY);
        expect(governance.decisions.not_superseded).toBe(governance.decisions.total);
        expect(governance.decisions.superseded).toBe(0);
        expect(governance.decisions.not_superseded_ids).toHaveLength(governance.decisions.total);
        expect(governance.decisions.not_superseded_ids).toEqual(expect.arrayContaining(["det-rpz-selection", "det-many-0", `det-many-${MANY - 1}`]));
        const titled = (governance.decisions as { not_superseded_titles?: { id: string; title: string }[]; more_not_superseded_titles?: number });
        expect(titled.not_superseded_titles).toHaveLength(10);
        expect(titled.not_superseded_titles?.every((d) => d.title.length > 0 && governance.decisions.not_superseded_ids.includes(d.id))).toBe(true);
        expect(titled.more_not_superseded_titles).toBe(governance.decisions.not_superseded_ids.length - 10);
        expect(governance.decisions.subject_ids).toContain("rpz-1");
        expect(governance.full_with).toContain('governance: "full"');
        expect(governance.full_with).toContain("ctx.decisions.query({ elementIds: subject_ids })");
        expect(preview.text).not.toContain("Synthetic public note");
        expect(preview.text).not.toContain("High-hazard commercial service protection");

        // Opt-in full detail on bim_run_script: returns every impacted decision record and notice in one call,
        // without changing apply_with.args or leaking private notes.
        const fullPreview = await call(env.client, "bim_run_script", {
          model_id: env.modelId,
          governance: "full",
          script: { reads: { levels: true, kinds: KINDS }, source: editRpz },
        });
        expect(fullPreview.body.status).toBe("previewed");
        const fullGov = fullPreview.body.governance as {
          decisions: typeof governance.decisions;
          decision_impacts: { id: string; title: string; publicNote?: string; superseded: boolean; privateNote?: string }[];
          notices: string[];
          full_with?: string;
        };
        expect(fullGov.decisions).toEqual(governance.decisions);
        expect(fullGov.full_with).toBeUndefined();
        expect(fullGov.decision_impacts).toHaveLength(governance.decisions.total);
        expect(fullGov.decision_impacts.some((d) => d.id === "det-many-0" && d.publicNote?.includes("Synthetic public note 0"))).toBe(true);
        expect(fullGov.decision_impacts.every((d) => !("privateNote" in d))).toBe(true);
        expect(fullGov.notices).toHaveLength(governance.decisions.total);
        expect(fullGov.notices.every((n) => n.startsWith("[decision:"))).toBe(true);
        expect(fullPreview.text.length).toBeGreaterThan(preview.text.length * 2);
        expect((fullPreview.body.apply_with as { args: JsonObject }).args).not.toHaveProperty("governance");

        // The detail on request: the script read the preview names returns each of those decisions whole.
        const readDetail = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ${JSON.stringify(KINDS)} },
  parameters: {},
  run(ctx) {
    ctx.report("decisions", ctx.decisions.query({ elementIds: ${JSON.stringify(governance.decisions.subject_ids)}, limit: 200 }));
  },
});`;
        const detail = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads: { levels: true, kinds: KINDS }, source: readDetail } });
        expect(detail.body.status).toBe("reported");
        const whole = ((detail.body.report as { label: string; value: unknown }[]).find((r) => r.label === "decisions")?.value ?? []) as { id: string; title: string; publicNote?: string }[];
        const byId = new Map(whole.map((d) => [d.id, d]));
        for (const id of governance.decisions.not_superseded_ids) expect(byId.has(id)).toBe(true);
        expect(byId.get("det-many-0")?.publicNote).toContain("Synthetic public note 0");
        expect(byId.get("det-rpz-selection")?.title.length).toBeGreaterThan(0);
        // What the preview no longer repeats is at least as large as that detail: the preview is well under half of it.
        expect(preview.text.length).toBeLessThan(JSON.stringify(whole).length / 2);

        // Nothing a person approves from is shortened: the changes, the checks, the approval and the apply step are whole.
        expect(preview.body.label).toBe("Reword RPZ-1 room");
        expect(preview.body.changes).toEqual({ creates: 1, edits: 1, deletes: 0 }); // the edit, and the change note ctx.note records
        expect(Array.isArray(preview.body.checks)).toBe(true);
        expect(preview.body.approval).toBe("session_allowed");
        expect((preview.body.detail_impacts as { viewId: string }[]).some((d) => d.viewId === "view-detail-rpz")).toBe(true);
        const applyWith = preview.body.apply_with as { tool: string; args: JsonObject };
        expect(applyWith.tool).toBe("bim_apply_output");
        expect(applyWith.args).not.toHaveProperty("governance");
        const applied = await apply(env.client, applyWith.args);
        expect(applied.body.status).toBe("saved");
      } finally {
        await env.close();
      }
    }, 120_000);

    it("reads a rule beyond the manifest id limit from a capped preview before applying", async () => {
      let model = seed;
      const ruleId = "a".repeat(196);
      // The stored rule id gains five characters. Other rules fill the list
      // past the preview limit and sort after this one.
      for (let i = 0; i <= DEFAULT_DECISION_IMPACT_LIMIT; i++) {
        const result = withUpgradePolicy(() => true, () => executeCommand(model, {
          type: "add_local_rule",
          rule: {
            ruleId: i === 0 ? ruleId : "z-" + i,
            title: "Check access", summary: "Keep service access clear.", discipline: "general",
            citation: { instrument: "Synthetic", edition: "2026", section: "1" },
            appliesAt: { anchors: [{ kind: "element", id: "rpz-1" }] },
            reads: [], produces: [], verification: { status: "verified" },
            publicNote: "Check the access panel.", privateNote: "Internal review only.",
          },
        }));
        if (!result.ok) throw new Error(result.error.message);
        model = result.model;
      }
      const env = await open("advisory", model);
      try {
        const preview = await call(env.client, "bim_run_script", {
          model_id: env.modelId, script: { reads: { levels: true, kinds: KINDS }, source: editRpz },
        });
        expect(preview.body.status).toBe("previewed");
        const { decisions, full_with } = preview.body.governance as { decisions: { not_superseded_ids: string[] }; full_with: string };
        expect(decisions).toMatchObject({ returned: DEFAULT_DECISION_IMPACT_LIMIT, may_be_truncated: true });
        expect(decisions).not.toHaveProperty("total");
        const ids = ["det-rpz-selection", "rule:" + ruleId];
        expect(decisions.not_superseded_ids).toEqual(expect.arrayContaining(ids));
        expect(full_with).toContain('reads.kinds to ["rule"]');
        // Include the rules in the runner's own slice too. This sends impacts through
        // the script output parser before the host recomputes them on the full model.
        const kinds = [...KINDS, "rule"];
        const inclusive = await call(env.client, "bim_run_script", {
          model_id: env.modelId, script: {
            reads: { levels: true, kinds },
            source: editRpz.replace(JSON.stringify(KINDS), JSON.stringify(kinds)),
          },
        });
        expect(inclusive.body.status).toBe("previewed");
        expect(inclusive.body.governance).toEqual(preview.body.governance);
        const reads = { kinds: ["rule"], ids: [ids[0]] };
        const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {},
  run(ctx) {
    ctx.report("records", ${JSON.stringify(ids)}.map(id => ctx.model.get(id)));
  },
});`;
        const detail = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads, source } });
        expect(detail.body).toMatchObject({
          status: "reported",
          report: [{ label: "records", value: [
            { id: ids[0], kind: "determination" },
            { id: ids[1], kind: "rule", rule: { publicNote: "Check the access panel." } },
          ] }],
        });
        expect(detail.text).not.toContain("Internal review only.");
        expect(detail.body.apply_with).toBeUndefined();
      } finally {
        await env.close();
      }
    }, 120_000);

    it("a decision superseded in the same script is counted and named as superseded", async () => {
      const env = await open();
      try {
        const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ${JSON.stringify(KINDS)} },
  parameters: {},
  run(ctx) {
    ctx.decisions.supersede({ determinationId: "det-rpz-selection", newDeterminationId: "det-rpz-selection-v2", value: "ASSE 1013 RPZ, reviewed", reasoning: "Reviewed with the room rename.", publicNote: "Reviewed with the room rename.", decidedBy: "Test Engineer" });
    ctx.edit({ type: "set_parameters", id: "rpz-1", scope: "instance", values: { room: "MEP / Electrical 101 (reviewed)" } });
    ctx.label("Reword RPZ-1 room and supersede its decision");
  },
});`;
        const preview = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads: { levels: true, kinds: KINDS }, source } });
        expect(preview.body.status).toBe("previewed");
        expect(preview.body.decision_impacts).toBeUndefined();
        const decisions = (preview.body.governance as { decisions: { total: number; not_superseded: number; superseded: number; not_superseded_ids: string[]; superseded_ids: string[] } }).decisions;
        expect(decisions.superseded_ids).toEqual(["det-rpz-selection"]);
        expect(decisions.superseded).toBe(1);
        expect(decisions.not_superseded_ids).not.toContain("det-rpz-selection");
        expect(decisions.total).toBe(decisions.superseded + decisions.not_superseded);
      } finally {
        await env.close();
      }
    }, 120_000);

    it("a refusal stays whole: under strict provenance the blocked edit still names each decision and its note", async () => {
      const env = await open("strict");
      try {
        const script = { reads: { levels: true, kinds: KINDS }, source: editRpz };
        const compact = await call(env.client, "bim_run_script", { model_id: env.modelId, script });
        expect(compact.body.status).toBe("stopped");
        expect(String(compact.body.message)).toContain("Strict provenance enforcement refused this edit");
        expect(String(compact.body.message)).toContain("det-rpz-selection");
        expect(String(compact.body.message)).toContain("High-hazard commercial service protection");
        expect(compact.body.apply_with).toBeUndefined();
        expect(compact.body.governance).toBeUndefined();
      } finally {
        await env.close();
      }
    }, 120_000);

    it("a preview with no impacted decision carries no governance block (control)", async () => {
      const env = await open();
      try {
        const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "create_level", levelId: "lvl-1117", name: "Mezzanine 1117", elevationMm: 9000 });
    ctx.note({ publicNote: "Add a mezzanine level for the preview control." });
    ctx.label("Add a level");
  },
});`;
        const preview = await call(env.client, "bim_run_script", { model_id: env.modelId, script: { reads: { levels: true }, source } });
        expect(preview.body.status).toBe("previewed");
        expect(preview.body.governance).toBeUndefined();
        expect(preview.body.decision_impacts).toBeUndefined();

        const fullNone = await call(env.client, "bim_run_script", { model_id: env.modelId, governance: "full", script: { reads: { levels: true }, source } });
        expect(fullNone.body.status).toBe("previewed");
        expect(fullNone.body.governance).toBeUndefined();
      } finally {
        await env.close();
      }
    }, 120_000);
  });

  it("fullGovernance keeps decision notices only and omits governance when there are no decision impacts", () => {
    expect(fullGovernance({ decisionImpacts: [], notices: ["[detail:v-1] stale"] })).toEqual({});
    const full = fullGovernance({
      decisionImpacts: [{ id: "det-1", kind: "determination", subjectId: "rpz-1", key: "k", title: "RPZ basis", status: "recorded", publicNote: "Public reason", superseded: false }],
      notices: ["[decision:det-1] RPZ basis (rpz-1, NOT superseded — review or supersede) — Public reason", "[detail:v-1] stale"],
    });
    expect(full.governance?.decisions).toMatchObject({ total: 1, not_superseded: 1, not_superseded_ids: ["det-1"] });
    expect(full.governance?.decision_impacts).toHaveLength(1);
    expect(full.governance?.notices).toEqual(["[decision:det-1] RPZ basis (rpz-1, NOT superseded — review or supersede) — Public reason"]);
  });

  it("keeps exact 200-character ids and avoids silently trimming a stored rule id", () => {
    const guidance = (id: string) => compactGovernance({ decisionImpacts: [
      { id, kind: "rule", subjectId: "rpz-1", key: id.slice(5), title: "Access", status: "verified", superseded: false },
    ] }).governance?.full_with;
    expect(guidance("rule:" + "a".repeat(195))).toContain("a few decision ids at a time with reads.ids");
    expect(guidance("rule:access ")).toContain('reads.kinds to ["rule"]');
  });

  it("does not claim an exact total when the kernel can have cut off the list", () => {
    const row = { kind: "determination" as const, subjectId: "rpz-1", key: "demo", title: "Demo", status: "active", superseded: false };
    const rows = Array.from({ length: DEFAULT_DECISION_IMPACT_LIMIT }, (_, i) => ({ ...row, id: "d-" + i }));
    const bounded = compactDecisionImpacts(rows);
    expect(bounded).toMatchObject({ returned: rows.length, may_be_truncated: true, not_superseded: rows.length });
    expect(bounded).not.toHaveProperty("total");
    expect(bounded.not_superseded_ids).toEqual(rows.map((r) => r.id));
    expect(compactDecisionImpacts(rows.slice(1))).toMatchObject({ total: rows.length - 1 });
  });

  it("names the first not-superseded decisions by title, so an approver reads what the change overrides", () => {
    const row = { kind: "determination" as const, subjectId: "rpz-1", key: "demo", status: "recorded", publicNote: "A note the preview leaves to a read." };
    const open = Array.from({ length: 13 }, (_, i) => ({ ...row, id: "open-" + i, title: "Open basis " + i, superseded: false }));
    const replaced = [{ ...row, id: "old-1", title: "Replaced basis", superseded: true, supersededBy: "new-1" }];
    const some = compactDecisionImpacts([...replaced, ...open]);
    expect(some.not_superseded_titles).toEqual(open.slice(0, 10).map((d) => ({ id: d.id, title: d.title })));
    expect(some.more_not_superseded_titles).toBe(3);
    expect(some.not_superseded_ids).toHaveLength(13);
    expect(JSON.stringify(some)).not.toContain("A note the preview leaves");
    expect(JSON.stringify(some)).not.toContain("Replaced basis");
    // Few enough to title them all: no remainder. None open: no titles.
    const few = compactDecisionImpacts(open.slice(0, 2));
    expect(few.not_superseded_titles).toHaveLength(2);
    expect(few).not.toHaveProperty("more_not_superseded_titles");
    expect(compactDecisionImpacts(replaced)).not.toHaveProperty("not_superseded_titles");
  });

  describe("approval count limit accounts for change kind and per-branch policy (#1117)", () => {
    const base = { edits: 0, deletes: 0, crossSystem: false, touchesSignoffs: false, insidePreviewedScope: true };

    it("keeps the 50-change threshold for general non-routing changes on Main", () => {
      expect(SESSION_APPROVAL_MAX_CHANGES).toBe(50);
      expect(scriptApprovalTier({ ...base, creates: 50 })).toEqual({ tier: "session_allowed" });
      expect(scriptApprovalTier({ ...base, creates: 51 })).toEqual({ tier: "ask_every_time", reasons: ["It changes 51 things at once (more than 50)."] });
    });

    it("allows additive run-routing creates up to SESSION_APPROVAL_MAX_ROUTING_CHANGES without weakening delete or edit gates", () => {
      expect(SESSION_APPROVAL_MAX_ROUTING_CHANGES).toBe(250);
      // Routine single-apartment routing: 90 new segments+fittings + 4 edits to tie into an existing stack, 0 deletes.
      expect(scriptApprovalTier({ ...base, creates: 90, additiveRunCreates: 90, edits: 4 })).toEqual({ tier: "session_allowed" });
      expect(scriptApprovalTier({ ...base, creates: 250, additiveRunCreates: 250 })).toEqual({ tier: "session_allowed" });
      // Past the routing ceiling still asks.
      expect(scriptApprovalTier({ ...base, creates: 251, additiveRunCreates: 251 })).toEqual({
        tier: "ask_every_time",
        reasons: ["It changes 251 things at once (more than 250)."],
      });
      // Smuggling > 50 non-routing creates or > 50 edits alongside routing creates still asks.
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 20 })).toEqual({
        tier: "ask_every_time",
        reasons: ["It changes 60 non-routing things at once (more than 50)."],
      });
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 80, edits: 51 })).toEqual({
        tier: "ask_every_time",
        reasons: ["It changes 51 non-routing things at once (more than 50)."],
      });
      // Any delete, sign-off, cross-system write, or out-of-scope change still asks every time.
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 80, deletes: 1 }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 80, touchesSignoffs: true }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 80, crossSystem: true }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 80, additiveRunCreates: 80, insidePreviewedScope: false }).tier).toBe("ask_every_time");
    });

    it("honors a host-configured branchMaxCreates only on isolated branches, never on Main, never for deletes or >50 edits, and capped at 500", () => {
      expect(SESSION_APPROVAL_MAX_BRANCH_CREATES_CAP).toBe(500);
      // Ignored on Main (`onBranch` absent or false).
      expect(scriptApprovalTier({ ...base, creates: 80 }, { branchMaxCreates: 150 }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 80, onBranch: false }, { branchMaxCreates: 150 }).tier).toBe("ask_every_time");
      // Honored on an isolated branch for additive creates.
      expect(scriptApprovalTier({ ...base, creates: 120, onBranch: true }, { branchMaxCreates: 150 })).toEqual({ tier: "session_allowed" });
      expect(scriptApprovalTier({ ...base, creates: 151, onBranch: true }, { branchMaxCreates: 150 })).toEqual({
        tier: "ask_every_time",
        reasons: ["It changes 151 things at once (more than 150)."],
      });
      // Never raises the 50-element cap on edits to existing elements, and never permits deletes.
      expect(scriptApprovalTier({ ...base, creates: 20, edits: 51, onBranch: true }, { branchMaxCreates: 150 })).toEqual({
        tier: "ask_every_time",
        reasons: ["It edits 51 existing things at once (more than 50)."],
      });
      expect(scriptApprovalTier({ ...base, creates: 80, deletes: 1, onBranch: true }, { branchMaxCreates: 150 }).tier).toBe("ask_every_time");
      // Clamped at the batch ceiling (500) and fail-closed on non-finite / small values.
      expect(scriptApprovalTier({ ...base, creates: 500, onBranch: true }, { branchMaxCreates: 9999 })).toEqual({ tier: "session_allowed" });
      expect(scriptApprovalTier({ ...base, creates: 501, onBranch: true }, { branchMaxCreates: 9999 }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 51, onBranch: true }, { branchMaxCreates: Number.NaN }).tier).toBe("ask_every_time");
      expect(scriptApprovalTier({ ...base, creates: 51, onBranch: true }, { branchMaxCreates: 30 }).tier).toBe("ask_every_time");
    });

    it("MCP round trip: routing >50 additive run segments+fittings is session_allowed and applies; adding a delete forces ask_every_time and refuses spoofing", async () => {
      const models = startInMemoryModelServer();
      await models.seed(starterModel("routing-ergonomics"));
      const host = createLocalHost({ server: models, repoRoot: process.cwd(), approve: "auto" });
      const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "issue-1117-routing", version: "1.0.0" });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        // Orthogonal serpentine drain run: 40 segments + 39 elbows = 79 additive run_segment/run_fitting creates (> 50).
        const routeMany = `import { defineScript, routes, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]!.id;
    const pts = [{ x: units.m(0), y: units.m(0) }];
    for (let i = 0; i < 20; i++) {
      const x = (i + 1) * 1.5;
      pts.push({ x: units.m(x), y: units.m(i % 2 === 0 ? 0 : 1.5) });
      pts.push({ x: units.m(x), y: units.m(i % 2 === 0 ? 1.5 : 0) });
    }
    routes.along(ctx, {
      domain: "pipe",
      system: { id: "apt-san", kind: "sanitary", name: "Apartment Sanitary" },
      level,
      height: units.m(2.6),
      size: routes.pipe(units.in(3), "pvc"),
      points: pts,
    });
    ctx.label("Route apartment sanitary drains");
  },
});`;
        const preview = await call(client, "bim_run_script", {
          model_id: "routing-ergonomics",
          script: { reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] }, source: routeMany },
        });
        expect(preview.body.status).toBe("previewed");
        const changes = preview.body.changes as { creates: number; edits: number; deletes: number };
        expect(changes.creates).toBeGreaterThan(50);
        expect(changes.deletes).toBe(0);
        expect(preview.body.approval).toBe("session_allowed");
        const landed = await apply(client, (preview.body.apply_with as { args: JsonObject }).args);
        expect(landed.body.status).toBe("saved");

        // Now route >50 new segments/fittings AND delete 1 existing segment -> MUST ask_every_time!
        const head = (await models.head("routing-ergonomics"))!;
        const existingSeg = Object.values(head.elements).find((el) => el.kind === "run_segment")!.id;
        const routeWithDelete = `import { defineScript, routes, units } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]!.id;
    ctx.edit({ type: "delete_elements", ids: [${JSON.stringify(existingSeg)}], policy: "disconnect" });
    const pts = [{ x: units.m(0), y: units.m(5) }];
    for (let i = 0; i < 20; i++) {
      const x = (i + 1) * 1.5;
      pts.push({ x: units.m(x), y: units.m(i % 2 === 0 ? 5 : 6.5) });
      pts.push({ x: units.m(x), y: units.m(i % 2 === 0 ? 6.5 : 5) });
    }
    routes.along(ctx, {
      domain: "pipe",
      system: { id: "apt-san", kind: "sanitary", name: "Apartment Sanitary" },
      level,
      height: units.m(2.6),
      size: routes.pipe(units.in(3), "pvc"),
      points: pts,
    });
    ctx.label("Route drains and delete one segment");
  },
});`;
        const delPreview = await call(client, "bim_run_script", {
          model_id: "routing-ergonomics",
          script: { reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] }, source: routeWithDelete },
        });
        expect(delPreview.body.status).toBe("previewed");
        expect(delPreview.body.approval).toBe("ask_every_time");
        expect(delPreview.body.approval_reasons).toEqual(expect.arrayContaining([expect.stringContaining("deletes 1 element")]));
        // Spoofing approval: "session_allowed" on bim_apply_output is refused.
        const applyArgs = (delPreview.body.apply_with as { args: JsonObject }).args;
        const spoofed = await call(client, "bim_apply_output", { ...applyArgs, approval: "session_allowed" });
        expect(spoofed.body.status).toBe("refused");
      } finally {
        host.dispose();
        await client.close();
        await models.close();
      }
    }, 120_000);

    it("MCP round trip: host branch approvalPolicy raises additive create limit on a branch only, and revocation before apply refuses stale session_allowed", async () => {
      const models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
      await models.seed(starterModel("branch-policy-demo"));
      let policy: ScriptApprovalPolicy | undefined = { branchMaxCreates: 150 };
      const local = createLocalHost({ server: models, repoRoot: process.cwd(), approve: "auto" });
      const host = { ...local, approvalPolicy: () => policy };
      const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "issue-1117-branch-policy", version: "1.0.0" });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const makeLevels = (prefix: string, count: number) => `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    for (let i = 0; i < ${count}; i++) ctx.edit({ type: "create_level", levelId: \`${prefix}-\${i}\`, name: \`${prefix} \${i}\`, elevationMm: 10000 + i * 100 });
    ctx.label("Create ${count} levels");
  },
});`;
        // On Main: host policy with branchMaxCreates: 150 is IGNORED -> 60 levels still ask_every_time!
        const onMain = await call(client, "bim_run_script", {
          model_id: "branch-policy-demo",
          branch: "main",
          script: { reads: { levels: true }, source: makeLevels("main-lvl", 60) },
        });
        expect(onMain.body.status).toBe("previewed");
        expect(onMain.body.approval).toBe("ask_every_time");

        // Create an isolated branch.
        const startBranch = await call(client, "bim_run_script", {
          model_id: "branch-policy-demo",
          branch: "main",
          script: { reads: {}, source: 'import { defineScript, branches } from "@permitzip/bim-script"; export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) { branches.create(ctx, { name: "Drain Layout" }); } });' },
        });
        expect(startBranch.body.status).toBe("previewed");
        const created = await apply(client, (startBranch.body.apply_with as { args: JsonObject }).args);
        expect(created.body.status).toBe("saved");

        // On the branch: 60 additive creates are session_allowed under branchMaxCreates: 150 and save cleanly.
        const onBranch = await call(client, "bim_run_script", {
          model_id: "branch-policy-demo",
          branch: "Drain Layout",
          script: { reads: { levels: true }, source: makeLevels("br-lvl", 60) },
        });
        expect(onBranch.body.status).toBe("previewed");
        expect(onBranch.body.approval).toBe("session_allowed");
        const savedBranch = await apply(client, (onBranch.body.apply_with as { args: JsonObject }).args);
        expect(savedBranch.body.status).toBe("saved");

        // Preview another 60 creates while policy is raised, then revoke the policy before apply -> MUST REFUSE!
        const pendingRevoke = await call(client, "bim_run_script", {
          model_id: "branch-policy-demo",
          branch: "Drain Layout",
          script: { reads: { levels: true }, source: makeLevels("revoked-lvl", 60) },
        });
        expect(pendingRevoke.body.status).toBe("previewed");
        expect(pendingRevoke.body.approval).toBe("session_allowed");
        policy = undefined;
        const refusedAfterRevoke = await call(client, "bim_apply_output", (pendingRevoke.body.apply_with as { args: JsonObject }).args);
        expect(refusedAfterRevoke.body.status).toBe("refused");
        expect(String(refusedAfterRevoke.body.message)).toContain("ask_every_time");
      } finally {
        local.dispose();
        await client.close();
        await models.close();
      }
    }, 120_000);
  });
});
