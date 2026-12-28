/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checks, defineScript, documents, routes, runScript, sliceModel, units, type ScriptContext, type ScriptDefinition } from "../src";

/**
 * #2261 in the kit: `checks.findingLedger`, `documents.decisionReach` and the
 * findings on `documents.coordinationTrace`. A duct through a beam (a hard
 * clash), an RFI on both linked to the clash, a determination answering it.
 * Spec edges: empty vs omitted lists, unknown options and sources, a partial
 * read refused (ledger, reach) or reported (trace), both or neither reach target.
 */
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sample" });

let model: ModelState;
let beam = "";
let duct = "";

beforeAll(async () => {
  const empty: ModelState = { modelId: "ledger", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "route",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      const ft = units.ft;
      const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
      const level = building.level(ctx, { id: "L1", name: "L1", elevation: ft(0) });
      beam = building.beam(ctx, { level, from: at(10, 0), to: at(10, 20), width: units.in(8), depth: units.in(18), baseOffset: ft(10) });
      duct = routes.along(ctx, { level, domain: "duct", size: routes.rect(units.in(12), units.in(8)), system: { id: "supply", kind: "supply_air" }, height: ft(9), points: [at(0, 10), at(20, 10)] }).segment(1);
      documents.addQuestion(ctx, { id: "rfi-1", number: "RFI-1", text: "Can the duct pass under the beam?", askOf: "Structural", elementIds: [duct, beam] });
      documents.linkRecords(ctx, "rfi-1", { target: { kind: "finding", id: `lint_rule:clash-hard:${[beam, duct].sort().join("|")}` }, relation: "about" });
      ctx.edit({ type: "record_determination", determinationId: "det-1", subject: { kind: "element", id: duct }, key: "routing.under_beam", value: "300 mm lower", title: "Duct drops 300 mm", reasoning: "The beam can't take the hole.", decidedBy: "R. Example", decidedAt: "2026-11-03T10:00:00.000Z", confidence: "high", links: [{ target: { kind: "question", id: "rfi-1" }, relation: "decided_from" }] });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: serverProtocol().features, pictures: false, onAfterEdits(m) { built = m; } });
  if (!checked.ok || !built) throw new Error("The ledger fixture did not build.");
  model = built;
}, 120_000);

async function read<T>(body: (ctx: ScriptContext) => T, reads: ScriptDefinition["manifest"]["reads"] = { all: true }): Promise<T> {
  let out: T | undefined;
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { out = body(ctx); ctx.report("done", true); } });
  await execute(model, script);
  return out as T;
}

async function refusal(body: (ctx: ScriptContext) => unknown, reads: ScriptDefinition["manifest"]["reads"] = { all: true }): Promise<string> {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { body(ctx); } });
  try {
    await execute(model, script);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("Expected a refusal.");
}

const clashId = () => `lint_rule:clash-hard:${[beam, duct].sort().join("|")}`;

describe("checks.findingLedger", () => {
  it("runs the clash check near the elements and links the clash to its RFI and the determination answering it", async () => {
    const ledger = await read((ctx) => checks.findingLedger(ctx, { elementIds: [duct, beam] }));
    const clash = ledger.entries.find((e) => e.findingId === clashId());
    expect(clash).toMatchObject({ found: true, rule: "clash-hard", standing: "open", decision: null, retracted: null });
    expect(clash?.links.questions).toEqual([expect.objectContaining({ id: "rfi-1", label: "RFI-1", how: "linked" })]);
    expect(clash?.links.determinations).toEqual([expect.objectContaining({ id: "det-1", how: "answers" })]);
    expect(ledger.sourcesRead).toContain("lint_rule");
    expect(ledger.missingElementIds).toEqual([]);
  });

  it("with sources, reads only those; without lint_rule it doesn't run the clash check", async () => {
    const only = await read((ctx) => checks.findingLedger(ctx, { elementIds: [duct], sources: ["question"] }));
    expect(only.sourcesRead).toEqual(["question"]);
    expect(only.entries.some((e) => e.findingId === clashId())).toBe(false);
    const clashes = await read((ctx) => checks.findingLedger(ctx, { elementIds: [duct], sources: ["lint_rule"] }));
    expect(clashes.entries.map((e) => e.findingId)).toEqual([clashId()]);
  });

  it("omitted elementIds reads every finding but runs no clash check; missing ids are reported", async () => {
    const all = await read((ctx) => checks.findingLedger(ctx));
    expect(all.elementIds).toBeNull();
    expect(all.sourcesRead).not.toContain("lint_rule");
    const gone = await read((ctx) => checks.findingLedger(ctx, { elementIds: ["nope"], sources: ["lint_rule"] }));
    expect(gone).toMatchObject({ entries: [], missingElementIds: ["nope"] });
  });

  it("refuses an empty list, a blank id, an unknown option and an unknown source (with a suggestion)", async () => {
    expect(await refusal((ctx) => checks.findingLedger(ctx, { elementIds: [] }))).toMatch(/elementIds is empty/);
    expect(await refusal((ctx) => checks.findingLedger(ctx, { sources: [] }))).toMatch(/sources is empty/);
    expect(await refusal((ctx) => checks.findingLedger(ctx, { elementIds: [" "] }))).toMatch(/every entry in elementIds is a non-empty string/);
    expect(await refusal((ctx) => checks.findingLedger(ctx, { elemntIds: [duct] } as never))).toMatch(/elementIds/);
    expect(await refusal((ctx) => checks.findingLedger(ctx, { sources: ["lint_rules"] }))).toMatch(/Did you mean "lint_rule"/);
  });

  it("refuses a partial read rather than miss decisions", async () => {
    expect(await refusal((ctx) => checks.findingLedger(ctx, { elementIds: [duct] }), { levels: true, kinds: ["run_segment", "beam"] })).toMatch(/whole model|reads: \{ all: true \}/);
  });
});

describe("documents.decisionReach", () => {
  it("from the RFI by id or by number reaches the clash, both elements and the determination", async () => {
    for (const questionId of ["rfi-1", "RFI-1"]) {
      const reach = await read((ctx) => documents.decisionReach(ctx, { questionId }));
      expect(reach.record).toMatchObject({ kind: "question", id: "rfi-1" });
      expect(reach.findings.map((f) => f.findingId)).toEqual([clashId()]);
      expect(reach.elements).toEqual([beam, duct].sort());
      expect(reach.determinations.map((d) => d.id)).toEqual(["det-1"]);
    }
    const back = await read((ctx) => documents.decisionReach(ctx, { determinationId: "det-1" }));
    expect(back.questions.map((q) => q.id)).toEqual(["rfi-1"]);
  });

  it("refuses both, neither, unknown and blank targets, and a partial read", async () => {
    expect(await refusal((ctx) => documents.decisionReach(ctx, { questionId: "rfi-1", determinationId: "det-1" } as never))).toMatch(/not both/);
    expect(await refusal((ctx) => documents.decisionReach(ctx, {} as never))).toMatch(/give questionId or determinationId/);
    expect(await refusal((ctx) => documents.decisionReach(ctx, { questionId: "RFI-9" }))).toMatch(/no question with the id or number "RFI-9"/);
    expect(await refusal((ctx) => documents.decisionReach(ctx, { determinationId: "rfi-1" }))).toMatch(/no determination "rfi-1"/);
    expect(await refusal((ctx) => documents.decisionReach(ctx, { questionId: "  " }))).toMatch(/non-empty/);
    expect(await refusal((ctx) => documents.decisionReach(ctx, { questionId: "rfi-1" }), { levels: true, kinds: ["question"] })).toMatch(/whole model|reads: \{ all: true \}/);
  });
});

describe("documents.coordinationTrace findings", () => {
  it("joins findings on a whole read; runs clashes only when asked", async () => {
    const plain = await read((ctx) => documents.coordinationTrace(ctx, [duct]));
    expect(plain.questions.map((q) => q.id)).toContain("rfi-1");
    expect(plain.findingSourcesRead).not.toContain("lint_rule");
    expect(plain.findingsNotRead).toBeUndefined();
    const withClashes = await read((ctx) => documents.coordinationTrace(ctx, [duct], { clashes: true }));
    expect(withClashes.findings.map((f) => [f.findingId, f.standing])).toContainEqual([clashId(), "open"]);
  });

  it("on a partial read keeps the records and reports why the findings are empty; refuses unknown options", async () => {
    const partial = await read((ctx) => documents.coordinationTrace(ctx, [duct], { clashes: true }), { levels: true, kinds: ["run_segment", "beam"] });
    expect(partial.elementIds).toEqual([duct]);
    expect(partial.findings).toEqual([]);
    expect(partial.findingsNotRead).toMatch(/whole model|reads: \{ all: true \}/);
    expect(await refusal((ctx) => documents.coordinationTrace(ctx, [duct], { clash: true } as never))).toMatch(/clashes/);
  });
});

it("never claims a disabled or unrun finding is gone from the live inventory", async () => {
  const orphan = `lint_rule:orphaned-fitting:${duct}`;
  let saved = model;
  for (const findingId of [clashId(), orphan]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(saved, {
      type: "record_finding_disposition", findingId, sourceVersion: "1", action: "accepted_known",
      reason: "Reviewed on site.", at: "2026-11-04T15:00:00.000Z",
    }, { actorId: "reviewer", actor: { id: "reviewer", name: "Reviewer", kind: "human" } }));
    if (!result.ok) throw new Error(result.error.message);
    saved = result.model;
  }
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const found = (id: string) => checks.findingLedger(ctx, { elementIds: [duct], sources: ["lint_rule"] }).entries.find((entry) => entry.findingId === id)?.found;
      expect(found(clashId())).toBe(true);
      expect(found(orphan)).toBeNull();
      checks.configureRules(ctx, { layer: "project", rules: { "clash-hard": { enabled: false } }, note: "This check is temporarily disabled." });
      expect(found(clashId())).toBeNull();
    },
  });
  await execute(saved, script);
});
