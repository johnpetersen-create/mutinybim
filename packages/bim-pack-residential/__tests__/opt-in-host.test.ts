/**
 * @jest-environment node
 *
 * Verifies `bim-pack-residential` through MutinyBIM's opt-in host route
 * (`MUTINYBIM_OPT_IN_ADDONS=bim-pack-residential`) with zero host-file edits:
 * - `createShowcaseDemoModel` and `createAddOnPreviewModel` with and without `addOnPack`
 * - real local MCP server (`startCli` + `InMemoryTransport`), `<= 10` advertised tools budget,
 *   natural reference searches, read/refusal isolation on pinned vs unpinned models and
 *   incomplete read slices, preview-without-mutation + `bim_apply_output`, and opt-in script examples.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { asElementId, buildSheetSceneFor, DEFAULT_SETTINGS, elementsOfKind, executeCommand, modelSetupOf, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { OPT_IN_ADDONS_ENV } from "@permitzip/bim-kernel/packs";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { z } from "zod";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { parseArgs, startCli, type CliOptions, type Started } from "../../bim-mcp/src/cli";
import { declaredReads } from "../../bim-mcp/src/examples";
import { startInMemoryModelServer, type LocalModelServer } from "../../bim-mcp/src/local/model-server";
import {
  addOnPack,
  RESIDENTIAL_MANIFEST,
  RESIDENTIAL_PACK_ID,
  RESIDENTIAL_PARAM,
  RESIDENTIAL_READ_IDS,
  RESIDENTIAL_SHOWCASE_MARKS,
  RESIDENTIAL_SHOWCASE_SHEET,
} from "../src";

const LISTED = "bim-pack-residential";
const PIN = { id: RESIDENTIAL_PACK_ID, version: RESIDENTIAL_MANIFEST.version };
const MODEL_SHOWCASE = "residential-showcase";
const ANSWER = z.looseObject({ content: z.array(z.looseObject({ text: z.string() })) });
const BODY = z.looseObject({
  status: z.string().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  report: z.array(z.looseObject({ label: z.string(), value: z.unknown() })).optional(),
  apply_with: z.looseObject({ args: z.record(z.string(), z.unknown()) }).optional(),
});
const REFERENCE = z.record(z.string(), z.unknown());
const TAKEOFF_SUMMARY = z.looseObject({
  format: z.string(),
  rowCount: z.number(),
  trades: z.array(z.string()),
});
const SHOWCASE_PROPOSAL = z.looseObject({
  read: z.string(),
  commands: z.array(z.string()),
});
const FINDING_LIST = z.array(z.looseObject({ rule: z.string() }));
const UA_LIFECYCLE_REPORT = z.looseObject({
  uaStatus: z.string(),
  uaPassed: z.boolean(),
  provisionSetId: z.string(),
  envelopeFingerprint: z.string().nullable(),
  thermalFindingCount: z.number(),
  thermalFindings: z.array(z.looseObject({ elementIds: z.array(z.string()), message: z.string() })),
});
type Body = z.infer<typeof BODY>;

const READ_SCRIPT = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.report("reads", ctx.reads().map((r) => r.id).filter((id) => id.startsWith("residential.")).sort());
    const starter = ctx.read<{ starter: { projectType: string; activeSlices: string[] } }>("residential.project_starters", { project_type: "adu" });
    ctx.report("starter", starter.starter.projectType);
    const { commands } = ctx.read<{ commands: { type: string; number?: string }[] }>("residential.showcase_commands", { levelId: "L1" });
    ctx.report("sheet", commands.filter((c) => c.type === "create_sheet").map((c) => c.number));
  },
});
`;

const PARTIAL_TAKEOFF_SCRIPT = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.report("takeoff", ctx.read("residential.master_takeoff", {}));
  },
});
`;

function level(modelId: string, packs: readonly { id: string; version: string }[]): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, packs: [...packs] },
  };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, revision: 0 as ModelState["revision"] };
}

describe("a tool server started with MUTINYBIM_OPT_IN_ADDONS=bim-pack-residential", () => {
  const client = new Client({ name: "residential-opt-in", version: "1" });
  const beforeEnv = process.env[OPT_IN_ADDONS_ENV];
  let models: LocalModelServer;
  let cli: Started | undefined;

  beforeAll(async () => {
    process.env[OPT_IN_ADDONS_ENV] = LISTED;
    models = startInMemoryModelServer({ seededModelsOnly: true });
    const options: CliOptions = parseArgs(["--approve", "auto"]) as CliOptions;
    let ready: Promise<{ readonly ok: boolean }> | undefined;
    cli = await startCli(
      options,
      process.cwd(),
      (host) => {
        ready = host.runner(undefined).availability();
        return [];
      },
      { server: models, where: "a test model server" },
      {
        serveStdio: async (make) => {
          const mcp = make();
          const [near, far] = InMemoryTransport.createLinkedPair();
          await Promise.all([client.connect(near), mcp.connect(far)]);
          return mcp;
        },
      },
    );
    expect(await ready).toEqual({ ok: true });
    await models.seed(level("pinned", [PIN]));
    await models.seed(level("live-cottage", [PIN]));
    await models.seed(createAddOnPreviewModel("ua-cottage", { optIn: [addOnPack] }));
    await models.seed(level("unpinned", []));
    await models.seed(createShowcaseDemoModel(MODEL_SHOWCASE, { optIn: [addOnPack] }));
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli?.close();
    if (beforeEnv === undefined) delete process.env[OPT_IN_ADDONS_ENV];
    else process.env[OPT_IN_ADDONS_ENV] = beforeEnv;
  });

  const call = async (name: string, args: Record<string, unknown>): Promise<Body> => {
    for (;;) {
      const text = ANSWER.parse(await client.callTool({ name, arguments: args })).content[0]?.text ?? "";
      if (!text.trimStart().startsWith("{")) return { message: text };
      const body = BODY.parse(JSON.parse(text));
      if (body.status !== "pending") return body;
    }
  };

  const reference = async (args: Record<string, unknown>): Promise<Record<string, unknown>> =>
    REFERENCE.parse(JSON.parse(ANSWER.parse(await client.callTool({ name: "bim_script_reference", arguments: args })).content[0]?.text ?? "{}"));

  it("pins the add-on and adds sheet RES-101 only when selected", async () => {
    const preview = createAddOnPreviewModel("residential-preview", { optIn: [addOnPack] });
    expect(modelSetupOf(preview).pins).toContainEqual(PIN);
    expect(preview.elements[asElementId("res-sheet")]).toMatchObject({ number: RESIDENTIAL_SHOWCASE_SHEET.number });

    const model = await models.head(MODEL_SHOWCASE);
    if (!model) throw new Error("Expected seeded Showcase model");
    expect(modelSetupOf(model).pins).toContainEqual(PIN);
    expect(model.elements[asElementId("res-sheet")]).toMatchObject({ number: RESIDENTIAL_SHOWCASE_SHEET.number });
    const marks = elementsOfKind(model.elements, "opening").map((el) => el.mark);
    for (const mark of Object.keys(RESIDENTIAL_SHOWCASE_MARKS)) expect(marks).toContain(mark);

    const plain = createShowcaseDemoModel("residential-not-selected");
    expect(modelSetupOf(plain).pins).toEqual([]);
    expect(plain.elements[asElementId("res-sheet")]).toBeUndefined();
    expect(elementsOfKind(plain.elements, "sheet").some((s) => s.id.startsWith("res-"))).toBe(false);
  });

  it("keeps the MCP server within the 10-tool budget and lists residential reads under target_add_ons", async () => {
    const listedTools = await client.listTools();
    expect(listedTools.tools.length).toBeGreaterThan(0);
    expect(listedTools.tools.length).toBeLessThanOrEqual(10);

    expect(String((await reference({})).opt_in_add_ons)).toContain("residential");
    const listed = JSON.stringify((await reference({ target_add_ons: ["residential"] })).addon_reads);
    for (const id of RESIDENTIAL_READ_IDS) expect(listed).toContain(id);
  });

  it("discovers residential reads via natural queries only when target_add_ons includes residential", async () => {
    for (const [search, expected] of [
      ["residential live sheets", "residential.showcase_commands"],
      ["residential energy screening", "residential.showcase_commands"],
      ["envelope takeoff", "residential.envelope_takeoff"],
      ["master residential takeoff", "residential.master_takeoff"],
      ["remodel", "residential.remodel_scope"],
      ["ua envelope fingerprint audit", "residential.energy_ua_audit"],
    ] as const) {
      const { hits } = await reference({ search, target_add_ons: ["residential"] });
      if (!Array.isArray(hits)) throw new Error("Expected reference search results");
      expect(hits.slice(0, 5)).toContainEqual(expect.objectContaining({ name: expected }));
      expect((await reference({ search })).hits).not.toContainEqual(expect.objectContaining({ name: expected }));
    }
  });

  it("allows a pinned model to reach residential reads, refuses partial takeoff slices, and refuses an unpinned model", async () => {
    const body = await call("bim_run_script", { model_id: "pinned", script: { reads: { levels: true }, source: READ_SCRIPT } });
    expect(body.report).toEqual([
      { label: "reads", value: [...RESIDENTIAL_READ_IDS].sort() },
      { label: "starter", value: "adu" },
      { label: "sheet", value: [RESIDENTIAL_SHOWCASE_SHEET.number] },
    ]);

    const partial = await call("bim_run_script", {
      model_id: MODEL_SHOWCASE,
      script: { reads: { levels: true }, source: PARTIAL_TAKEOFF_SCRIPT },
    });
    expect(partial).toMatchObject({ code: "script_error" });
    expect(partial.message).toContain("Set reads: { all: true }");

    const denied = await call("bim_run_script", { model_id: "unpinned", script: { reads: { levels: true }, source: READ_SCRIPT } });
    expect(denied).toMatchObject({ code: "script_error" });
    expect(denied.message).toContain('No add-on read "residential.project_starters" on this model. ctx.reads() lists them.');
  }, 120_000);

  it("previews without mutating state, then applies a residential parameter edit on RES-W1", async () => {
    const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { ids: ["res-wall-s"], kinds: ["opening"] },
  parameters: {},
  run(ctx) {
    const win = ctx.model.ofKind("opening").find((r) => r.id === "res-win-1");
    if (!win) throw new Error("Expected res-win-1 on RES-101 Showcase.");
    ctx.note({ publicNote: "Specify head flashing on RES-W1." });
    ctx.edit({
      type: "set_element_values",
      elementIds: [win.id],
      values: { "${RESIDENTIAL_PARAM.headFlashingSpecified}": true },
    });
  },
});
`;
    const before = await models.head(MODEL_SHOWCASE);
    const preview = await call("bim_run_script", { model_id: MODEL_SHOWCASE, script: { source } });
    expect(preview).toMatchObject({ status: "previewed", apply_with: { args: expect.any(Object) } });
    expect(await models.head(MODEL_SHOWCASE)).toBe(before);
    expect(await call("bim_apply_output", preview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });
    const after = await models.head(MODEL_SHOWCASE);
    expect(after?.revision).toBe((before?.revision ?? -1) + 1);
    expect(after?.elements[asElementId("res-win-1")]).toMatchObject({
      values: { [RESIDENTIAL_PARAM.headFlashingSpecified]: true },
    });
  }, 120_000);

  it("discovers, checks and previews both live sheets, then reads them back without duplicating the cottage", async () => {
    const source = OPT_IN_EXAMPLE_SOURCES["residential-live-sheets"];
    if (!source) throw new Error("Generate the live sheets example");
    expect(await reference({ target_add_ons: ["residential"], topic: "residential.showcase_commands" })).toMatchObject({ example: source });
    const script = { reads: declaredReads(source), source };
    const request = { model_id: "live-cottage", script };
    const before = await models.head(request.model_id);
    expect(await call("bim_check_output", request)).toMatchObject({ status: "ok", findings: [] });
    const preview = await call("bim_run_script", request);
    expect(preview).toMatchObject({ status: "previewed", apply_with: { args: expect.any(Object) } });
    expect(await models.head(request.model_id)).toBe(before);
    const summary = {
      sheetId: "res-sheet",
      blocks: [
        { id: "res-takeoff", template: "residential.takeoff_sheet" },
        { id: "res-screening", template: "residential.screening_sheet" },
      ],
      proof: { collision: 0, tight: 0, unit_leak: 0, note_overhang: 0, viewport_overhang: 0, viewport_overlap: 0, value_mismatch: 0 },
    };
    expect(preview.report?.[0]?.value).toMatchObject({ ...summary, added: true, energy: { fingerprint: "not recorded" } });
    expect(await call("bim_apply_output", preview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });
    const again = await call("bim_run_script", request);
    expect(again.status).toBe("reported");
    expect(again.report?.[0]?.value).toMatchObject({ ...summary, added: false });
    const full = await models.head(MODEL_SHOWCASE);
    if (!full) throw new Error("Missing Showcase");
    withPackSet(PackSet.create([...installedFirstPartyPacks(), addOnPack]), () => {
      const svg = sceneToSvg(buildSheetSceneFor(full, "res-sheet", { projectName: "Showcase" }));
      expect(svg).toMatch(/Lap siding planks/i);
      expect(svg).toMatch(/SHA-384 fingerprint/i);
      expect(sheetProof(full, "res-sheet").counts).toMatchObject(summary.proof);
      expect(sheetProof({ ...full, settings: { ...full.settings, unitSystem: "metric" } }, "res-sheet").counts)
        .toMatchObject(summary.proof);
    });
  }, 120_000);

  it("serves and executes the residential-master-takeoff, showcase, and showcase-check opt-in examples", async () => {
    const takeoffExample = OPT_IN_EXAMPLE_SOURCES["residential-master-takeoff"] ?? "";
    expect(takeoffExample.length).toBeGreaterThan(0);
    expect(await reference({ target_add_ons: ["residential"], topic: "residential.master_takeoff" })).toMatchObject({
      example: takeoffExample,
    });
    const takeoffBody = await call("bim_run_script", {
      model_id: MODEL_SHOWCASE,
      script: { reads: declaredReads(takeoffExample), source: takeoffExample },
    });
    expect(takeoffBody.status).toBe("reported");
    const summary = TAKEOFF_SUMMARY.parse(takeoffBody.report?.[0]?.value);
    expect(summary.format).toBe("residential.master-takeoff/v1");
    expect(summary.rowCount).toBeGreaterThan(10);
    expect(summary.trades).toEqual(expect.arrayContaining(["decks", "envelope", "interiors", "roofing"]));

    const showcaseExample = OPT_IN_EXAMPLE_SOURCES.showcase ?? "";
    const proposedBody = await call("bim_run_script", {
      model_id: "pinned",
      script: { reads: declaredReads(showcaseExample), source: showcaseExample },
    });
    const proposedRow = proposedBody.report
      ?.map((r) => SHOWCASE_PROPOSAL.safeParse(r.value))
      .find((p) => p.success && p.data.read === "residential.showcase_commands");
    expect(proposedRow?.data?.commands).toEqual(expect.arrayContaining(["add_architecture", "create_element", "create_sheet"]));

    const checkExample = OPT_IN_EXAMPLE_SOURCES["showcase-check"] ?? "";
    const checkBody = await call("bim_run_script", {
      model_id: "pinned",
      script: { reads: declaredReads(checkExample), source: checkExample },
    });
    const residentialRules = FINDING_LIST.parse(checkBody.report?.[0]?.value ?? [])
      .map((f) => f.rule)
      .filter((r) => r.startsWith("residential."));
    expect(new Set(residentialRules)).toEqual(
      new Set([
        "residential.exterior_opening_flashing",
        "residential.deck_guard_required",
        "residential.deck_ledger_flashing",
      ]),
    );

    const uaExample = OPT_IN_EXAMPLE_SOURCES["residential-energy-ua-audit"] ?? "";
    expect(uaExample.length).toBeGreaterThan(0);
    expect(await reference({ target_add_ons: ["residential"], topic: "residential.energy_ua_audit" })).toMatchObject({
      example: uaExample,
    });
    const uaPreview = await call("bim_run_script", {
      model_id: "ua-cottage",
      script: { reads: declaredReads(uaExample), source: uaExample },
    });
    expect(uaPreview.status).toBe("previewed");
    const validLifecycle = UA_LIFECYCLE_REPORT.parse(uaPreview.report?.[0]?.value);
    expect(validLifecycle.uaStatus).toBe("pass");
    expect(validLifecycle.uaPassed).toBe(true);
    expect(validLifecycle.envelopeFingerprint).toMatch(/^sha384:[0-9a-f]{96}$/);
    expect(validLifecycle.thermalFindingCount).toBe(0);
    expect(await call("bim_apply_output", uaPreview.apply_with?.args ?? {})).toMatchObject({ status: "saved" });

    const stalePreview = await call("bim_run_script", {
      model_id: "ua-cottage",
      script: {
        reads: declaredReads(uaExample),
        source: uaExample,
      },
      values: { worsen_south_wall_without_refresh: true },
    });
    expect(stalePreview.status).toBe("previewed");
    const staleLifecycle = UA_LIFECYCLE_REPORT.parse(stalePreview.report?.[0]?.value);
    expect(staleLifecycle.uaPassed).toBe(false);
    expect(staleLifecycle.envelopeFingerprint).not.toBe(validLifecycle.envelopeFingerprint);
    expect(staleLifecycle.thermalFindingCount).toBeGreaterThanOrEqual(3);
    const flaggedIds = staleLifecycle.thermalFindings.flatMap((f) => f.elementIds);
    expect(flaggedIds).toEqual(expect.arrayContaining(["res-wall-s", "res-win-2", "res-ua-tradeoff"]));
  }, 120_000);
});

describe("a tool server with no opt-in list", () => {
  const client = new Client({ name: "residential-no-list", version: "1" });
  const beforeEnv = process.env[OPT_IN_ADDONS_ENV];
  let cli: Started | undefined;

  beforeAll(async () => {
    delete process.env[OPT_IN_ADDONS_ENV];
    // As on the pinned host, finish building the local script runner during
    // setup. The discovery check should measure a request on a ready host.
    let ready: Promise<{ readonly ok: boolean }> | undefined;
    cli = await startCli(
      parseArgs([]) as CliOptions,
      process.cwd(),
      (host) => {
        ready = host.runner(undefined).availability();
        return [];
      },
      { server: startInMemoryModelServer({ seededModelsOnly: true }), where: "a test model server" },
      {
        serveStdio: async (make) => {
          const mcp = make();
          const [near, far] = InMemoryTransport.createLinkedPair();
          await Promise.all([client.connect(near), mcp.connect(far)]);
          return mcp;
        },
      },
    );
    expect(await ready).toEqual({ ok: true });
  }, 120_000);

  afterAll(async () => {
    await client.close();
    await cli?.close();
    if (beforeEnv === undefined) delete process.env[OPT_IN_ADDONS_ENV];
    else process.env[OPT_IN_ADDONS_ENV] = beforeEnv;
  });

  it("names no opt-in add-on and lists none of the Residential reads", async () => {
    const index = REFERENCE.parse(
      JSON.parse(ANSWER.parse(await client.callTool({ name: "bim_script_reference", arguments: {} })).content[0]?.text ?? "{}"),
    );
    expect(index.opt_in_add_ons).toBeUndefined();
    const targeted =
      ANSWER.parse(await client.callTool({ name: "bim_script_reference", arguments: { target_add_ons: ["residential"] } }))
        .content[0]?.text ?? "";
    expect(targeted).not.toContain("residential.master_takeoff");
  });
});
