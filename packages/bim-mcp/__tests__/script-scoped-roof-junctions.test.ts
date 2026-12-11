/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision } from "@permitzip/bim-kernel";
import { checks, defineScript, RUNNER_CONTRACT, runScript, type ScriptRunRequest } from "@permitzip/bim-script";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { createBimToolServer, LOCAL_SCHEMAS } from "../src";
import { createLocalHost, startInMemoryModelServer } from "../src/local";

installFirstPartyAddOns();

const LEVEL = "Level 1";
const SOURCE = `import { checks, defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: { kinds: ["wall"] }, parameters: {},
  run(ctx) {
    ctx.report("Roof junctions", checks.clashReport(ctx, { types: ["junctions"], level: "Level 1", detail: "full" }));
  },
});`;
const script = defineScript({
  kind: "layout",
  reads: { kinds: ["wall"] },
  parameters: {},
  run(ctx) {
    ctx.report("Roof junctions", checks.clashReport(ctx, { types: ["junctions"], level: LEVEL, detail: "full" }));
  },
});

const addLevel = { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7000 } as const;
const changeRoof = { type: "set_element_values", elementIds: ["roof"], values: { "test.description": "Changed" } } as const;

async function open({ wallEnd = false, sameLevel = false, deleted = false, loweredTop = false, lookupFailure, edit }: {
  wallEnd?: boolean; sameLevel?: boolean; deleted?: boolean; loweredTop?: boolean; lookupFailure?: "denied" | "changed"; edit?: "level" | "level-reading-walls" | "roof";
} = {}) {
  const command = edit === "roof" ? changeRoof : addLevel;
  const reads = edit === "level" ? {} : { kinds: ["wall"] };
  const source = edit ? `import { defineScript } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout", reads: ${JSON.stringify(reads)}, parameters: {},
  run(ctx) { ctx.edit(${JSON.stringify(command)}); },
});` : SOURCE;
  const scriptToRun = edit ? defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { ctx.edit(command); } }) : script;
  const fixture = twoLevels("scoped-roof-junctions");
  if (loweredTop) fixture.ok({ type: "update_level", levelId: "L1", elevationMm: 3000 });
  const roofStart = loweredTop ? -500 : 2500;
  fixture.ok({
    type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: sameLevel ? "L1" : "L2",
    placement: { kind: "area", outline: [{ x: roofStart, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: roofStart, y: 1000 }] },
    ...(sameLevel ? { values: { "architecture.base_offset_mm": 3000 } } : {}),
  });
  fixture.ok({
    type: "create_element", kind: "wall", elementId: "wall", levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    topSurface: { to: "roof", elementId: "roof" },
  });
  fixture.ok({
    type: "create_element", kind: "architecture.roof", elementId: "other-roof", levelId: "L2",
    placement: { kind: "area", outline: [{ x: 10000, y: -500 }, { x: 17000, y: -500 }, { x: 17000, y: 1000 }, { x: 10000, y: 1000 }] },
  });
  fixture.ok({
    type: "create_element", kind: "wall", elementId: "other-wall", levelId: "L2",
    placement: { kind: "line", start: { x: 10500, y: 0 }, end: { x: 16500, y: 0 } },
  });
  if (wallEnd) fixture.ok({ type: "set_wall_end_attachment", wallId: "wall", end: "start", target: { wallId: "other-wall", part: "end" } });
  if (deleted) fixture.ok({ type: "delete_elements", ids: ["roof"], policy: "disconnect" });

  const models = startInMemoryModelServer();
  const wall = fixture.head.elements.wall;
  if (wall?.kind !== "wall") throw new Error("Expected the fixture's wall");
  await models.seed(loweredTop ? {
    ...fixture.head,
    settings: { ...fixture.head.settings, unitSystem: "metric" },
    // A saved top below the roof. An ordinary edit of the attachment rederives this height.
    elements: { ...fixture.head.elements, wall: { ...wall, height: wall.height - 150 } },
  } : fixture.head);
  const run = jest.fn(async (request: ScriptRunRequest) => {
    const output = await runScript(scriptToRun, request);
    return { ok: true as const, output, ms: 1, bytes: 100 };
  });
  const host = createLocalHost({ server: models, repoRoot: process.cwd(), runner: { id: "capture", limits: RUNNER_CONTRACT, run } });
  const withModel = host.withModel.bind(host);
  const access = jest.spyOn(host, "withModel").mockImplementation((extra, args, work) => {
    if (args.level || !lookupFailure) return withModel(extra, args, work);
    if (lookupFailure === "denied") return Promise.reject(new Error("Full-model read access denied"));
    return withModel(extra, args, async (session) => {
      const full = session.model();
      const snapshot = jest.spyOn(session, "model").mockReturnValue({ ...full, revision: asRevision(full.revision + 1) });
      try { return await work(session); } finally { snapshot.mockRestore(); }
    });
  });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "scoped-roof-junctions", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  return {
    revision: fixture.head.revision,
    run,
    access,
    async call(name: "bim_check_output" | "bim_run_script", options: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
      const { content } = await client.callTool({ name, arguments: {
        project_id: "local", model_id: fixture.head.modelId, level: LEVEL,
        script: { source }, ...options,
      } });
      const [first] = content as { text: string }[];
      const text = first!.text;
      return text.startsWith("{") ? JSON.parse(text) as Record<string, unknown> : { message: text };
    },
    async close() {
      access.mockRestore();
      await client.close();
      await models.close();
    },
  };
}

function clashReport(rule: string, message: RegExp) {
  return { total: 1, findings: [{ rule, message: expect.stringMatching(message), elementIds: ["roof", "wall"], at: { level: LEVEL } }] };
}

function finding(rule: string, message: RegExp) {
  return {
    status: "reported", nothing_changed: true,
    report: [{ label: "Roof junctions", value: clashReport(rule, message) }],
  };
}

describe("scoped MCP script reads for a wall's named roof", () => {
  it("distinguishes an off-storey wall-end target from a deleted wall", async () => {
    const env = await open({ wallEnd: true });
    try {
      const scoped = await env.call("bim_run_script");
      expect(scoped.report).toEqual([{ label: "Roof junctions", value: expect.objectContaining({
        findings: expect.arrayContaining([expect.objectContaining({ rule: "wall-end-junction", message: expect.stringMatching(/does not join/i) })]),
      }) }]);
      const ids = Object.keys(env.run.mock.calls[0]![0].slice.elements);
      expect(ids).toContain("other-wall");
      const whole = await env.call("bim_run_script", { level: undefined });
      expect(scoped.report).toEqual(whole.report);
    } finally { await env.close(); }
  });

  it("includes the bound Level 2 roof in the checked and executed Level 1 slice", async () => {
    const env = await open();
    try {
      expect(await env.call("bim_check_output")).toMatchObject({ status: "ok", reads: {
        revision: env.revision, elements: 4, kinds: { wall: 1, level: 2, "architecture.roof": 1 },
      } });
      expect(await env.call("bim_run_script")).toMatchObject(finding("wall-junction-coverage", /misses .* of the wall top in plan/));
      expect(env.run).toHaveBeenCalledTimes(1);
      const { slice } = env.run.mock.calls[0]![0];
      expect(slice.revision).toBe(env.revision);
      expect(Object.keys(slice.elements).sort()).toEqual(["L1", "L2", "roof", "wall"]);
    } finally { await env.close(); }
  });

  it("includes the roof in host-generated preview clashes without sending it to the runner", async () => {
    const env = await open({ edit: "level" });
    try {
      expect(await env.call("bim_run_script", { clashes: { scope: "all", types: ["junctions"], detail: "full" } })).toMatchObject({
        status: "previewed", clashes: clashReport("wall-junction-coverage", /misses .* of the wall top in plan/),
      });
      expect(env.run).toHaveBeenCalledTimes(1);
      expect(env.run.mock.calls[0]![0].slice.elements).toEqual({});
    } finally { await env.close(); }
  });

  it("reports the same vertical clearance above a raised storey when the run is scoped", async () => {
    const env = await open({ loweredTop: true });
    try {
      const scoped = await env.call("bim_run_script");
      expect(scoped).toMatchObject(finding("wall-junction-clearance", /150 mm below at station 0 mm/));
      expect(scoped).toMatchObject({ report: [{ value: { findings: [{ at: { z_ft: expect.closeTo(3850 / 304.8, 4) } }] } }] });
      expect(Object.keys(env.run.mock.calls[0]![0].slice.elements).sort()).toEqual(["L1", "L2", "roof", "wall"]);
      const whole = await env.call("bim_run_script", { level: undefined });
      expect(scoped.report).toEqual(whole.report);
    } finally { await env.close(); }
  });

  it("reports vertical clearance in host preview clashes even with empty script reads", async () => {
    const env = await open({ loweredTop: true, edit: "level" });
    try {
      expect(await env.call("bim_run_script", { clashes: { scope: "all", types: ["junctions"], detail: "full" } })).toMatchObject({
        status: "previewed", clashes: clashReport("wall-junction-clearance", /150 mm below/),
      });
      expect(env.run.mock.calls[0]![0].slice.elements).toEqual({});
    } finally { await env.close(); }
  });

  it("reads the whole model once when the slice and the preview clashes need the same roof", async () => {
    const env = await open({ edit: "level-reading-walls" });
    try {
      expect(await env.call("bim_run_script", { clashes: { scope: "all", types: ["junctions"], detail: "full" } })).toMatchObject({
        status: "previewed", clashes: clashReport("wall-junction-coverage", /misses .* of the wall top in plan/),
      });
      expect(Object.keys(env.run.mock.calls[0]![0].slice.elements).sort()).toEqual(["L1", "L2", "roof", "wall"]);
      // The roof read for the runner's slice also serves the host's check: Level 1, then the whole model, once.
      expect(env.access.mock.calls.map(([, args]) => args.level)).toEqual([LEVEL, undefined]);
    } finally { await env.close(); }
  });

  it("refuses an edit to the roof loaded only as an off-area read dependency", async () => {
    const env = await open({ edit: "roof" });
    try {
      const result = await env.call("bim_run_script");
      expect(env.run).toHaveBeenCalledTimes(1);
      expect(env.run.mock.calls[0]![0].slice.elements.roof?.kind).toBe("architecture.roof");
      expect(result).toMatchObject({ status: expect.stringMatching(/^(has_issues|refused)$/), nothing_changed: true,
        message: expect.stringMatching(/roof/i) });
      expect(result).not.toHaveProperty("apply_with");
    } finally { await env.close(); }
  });

  it("reports a roof as missing after deletion", async () => {
    const env = await open({ deleted: true });
    try {
      expect(await env.call("bim_run_script")).toMatchObject(finding("wall-junction-target", /missing roof/));
    } finally { await env.close(); }
  });

  it("uses the scoped session alone when it already contains the roof", async () => {
    const env = await open({ sameLevel: true });
    try {
      expect(await env.call("bim_run_script")).toMatchObject(finding("wall-junction-coverage", /misses .* of the wall top in plan/));
      expect(env.access.mock.calls.map(([, args]) => args.level)).toEqual([LEVEL]);
    } finally { await env.close(); }
  });

  it.each([
    ["denied", /read access denied/i],
    ["changed", /model changed while checking a bound surface/i],
  ] as const)("refuses to run when the roof lookup cannot read the same revision (%s)", async (lookupFailure, message) => {
    const env = await open({ lookupFailure });
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await env.call("bim_run_script");
      expect(result).toHaveProperty("message", expect.stringMatching(message));
      expect(result).not.toHaveProperty("report");
      expect(env.access.mock.calls.map(([, args]) => args.level)).toEqual([LEVEL, undefined]);
      expect(env.run).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      await env.close();
    }
  });
});
