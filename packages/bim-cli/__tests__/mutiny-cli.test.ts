/**
 * @jest-environment node
 *
 * `mutiny`, end to end on model files in a temp folder: each command run the
 * way the bin runs it (runMutiny with node:fs), with the real local script
 * runner, the real IFC writer and the real tool server.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { danglingReferences, entityCounts, exportIfc4Architecture, importIfc, readStep } from "@permitzip/bim-ifc";
import { asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { CORE_TOOL_BUDGET } from "@permitzip/bim-mcp";
import { starterModel } from "@permitzip/bim-mcp/local";
import { evaluateClashReport, KIT_EXAMPLES } from "@permitzip/bim-script";
import { AgentSessionError } from "@permitzip/bim-sync";
import { runMutiny, type MutinyIo } from "../src/cli";
import { crossingGridModel } from "../../bim-mcp/testing/crossing-grid";
import { modelFileText, modelIdForPath, parseModelFile } from "../src/model-file";

const REPO_ROOT = path.resolve(__dirname, "../../..");

const ONE_WALL = `import { defineScript, units, building } from "@permitzip/bim-script";
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("One wall on Level 1");
    building.walls(ctx, { level: "Level 1", points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0) }], thickness: units.in(6), height: units.ft(10) });
  },
});
`;

const NO_SUCH_LEVEL = ONE_WALL.replace('level: "Level 1"', 'level: "Level 9"');

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

let dir: string;
const at = (name: string) => path.join(dir, name);

function io(extra: Partial<MutinyIo> = {}, sink: { out: string[]; err: string[] } = { out: [], err: [] }): MutinyIo {
  return {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async (f, bytes) => {
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, bytes);
    },
    stdout: (t) => sink.out.push(t),
    stderr: (t) => sink.err.push(t),
    now: () => "2026-12-01T00:00:00Z",
    ...extra,
  };
}

async function mutiny(...argv: string[]): Promise<Ran> {
  const sink = { out: [] as string[], err: [] as string[] };
  const code = await runMutiny(argv, io({}, sink));
  return { code, out: sink.out.join("\n"), err: sink.err.join("\n") };
}

const json = (r: Ran) => JSON.parse(r.out) as Record<string, unknown>;
const modelAt = (f: string): ModelState => parseModelFile(readFileSync(f, "utf8"), f);
const kinds = (m: ModelState) => Object.values(m.elements).map((e) => e.kind);

beforeAll(async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  dir = mkdtempSync(path.join(tmpdir(), "mutiny-"));
  // One example model, shared by the reads below (it takes a few seconds to build).
  expect((await mutiny("new", at("office.model.json"), "--example", "small-office")).code).toBe(0);
}, 120_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mutiny new, info, query and examples", () => {
  it("new makes a model with one level, named after the file", async () => {
    const r = await mutiny("new", at("blank.model.json"), "--json");
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ status: "made", modelId: "blank", countsByKind: { level: 1 } });
    expect(modelAt(at("blank.model.json"))).toEqual(starterModel("blank"));
  });

  it("new refuses to replace a file without --force, and names an unknown example's alternatives", async () => {
    const again = await mutiny("new", at("office.model.json"));
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already there\. Give --force/);
    const unknown = await mutiny("new", at("x.model.json"), "--example", "nope");
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain("small-office");
    expect(existsSync(at("x.model.json"))).toBe(false);
  });

  it("new --example builds what the example builds", () => {
    const m = modelAt(at("office.model.json"));
    expect(m.modelId).toBe("office");
    expect(kinds(m).filter((k) => k === "wall")).toHaveLength(12);
    expect(kinds(m).filter((k) => k === "sheet")).toHaveLength(2);
  });

  it("info summarises levels, sheets and counts", async () => {
    const r = await mutiny("info", at("office.model.json"), "--json");
    expect(r.code).toBe(0);
    const body = json(r);
    expect(body).toMatchObject({ modelId: "office", openIssues: 0 });
    expect((body.levels as { name: string }[]).map((l) => l.name)).toEqual(["Level 1", "Level 2"]);
    expect((body.sheets as { number: string }[]).map((s) => s.number)).toEqual(["A-101", "A-102"]);
    expect((await mutiny("info", at("office.model.json"))).out).toMatch(/sheets: A-101 Level 1 floor plan, A-102 Level 2 floor plan/);
  });

  it("query lists elements by kind", async () => {
    const r = await mutiny("query", at("office.model.json"), "--kind", "wall", "--limit", "3", "--json");
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ total: 12 });
    expect(json(r).rows).toHaveLength(3);
  });

  it("query refuses a kind it can't find in words that name the close ones, as bim_query_elements does", async () => {
    const r = await mutiny("query", at("office.model.json"), "--kind", "wal");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/No element kind wal\. Close: [^.]*\bwall\b/);
    const sweeps = await mutiny("query", at("office.model.json"), "--kind", "architecture.sweep", "--json");
    expect(sweeps.code).toBe(0);
    expect(json(sweeps)).toMatchObject({ total: 0 });
  });

  it("writes a whole JSON response to a pipe through the bin", () => {
    const office = modelAt(at("office.model.json"));
    const wall = Object.values(office.elements).find((element) => element.kind === "wall");
    if (!wall) throw new Error("Missing test wall");
    const walls = Object.fromEntries(Array.from({ length: 500 }, (_, i) => {
      const id = `wall-${i}`;
      return [id, { ...wall, id }];
    }));
    const file = at("many-walls.model.json");
    writeFileSync(file, JSON.stringify({ ...office, elements: { ...office.elements, ...walls } }));
    const result = spawnSync(process.execPath, [
      path.join(REPO_ROOT, "packages/bim-cli/bin/mutiny.mjs"),
      "query", file, "--kind", "wall", "--limit", "500", "--json",
    ], { cwd: REPO_ROOT, encoding: "utf8", timeout: 45_000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).rows).toHaveLength(500);
  }, 60_000);

  it("variants prepare names the field that is wrong in the selections", async () => {
    await mutiny("new", at("variants.model.json"));
    const pin = JSON.parse((await mutiny("variants", "pin", at("variants.model.json"))).out) as { snapshot: string };
    const pick = (id: string) => ({ id, name: id, projectLabel: "Sample", monochrome: false, sheets: [{ sheetId: "s", number: "G-1", title: "Plan", views: [null], noteIds: [] }] });
    writeFileSync(at("variants.json"), JSON.stringify([pick("owner"), pick("submission")]));
    const r = await mutiny("variants", "prepare", at("variants.model.json"), "--spec", at("variants.json"), "--snapshot", pin.snapshot, "--out", at("variants-out"));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/variants\.json can't be used: 0\.sheets\.0\.views\.0: /);
  });

  it("examples lists the kit's examples", async () => {
    const r = await mutiny("examples", "--json");
    expect((JSON.parse(r.out) as { name: string }[]).map((e) => e.name)).toEqual(KIT_EXAMPLES.map((e) => e.name));
  });

  it("a file that isn't a model, or isn't there, is refused in words with exit 1", async () => {
    writeFileSync(at("bad.model.json"), JSON.stringify({ hello: 1 }));
    const bad = await mutiny("info", at("bad.model.json"));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/isn't a model: it has no modelId, revision, elements, connections, settings/);
    const missing = await mutiny("info", at("nowhere.model.json"));
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/There is no file .*mutiny new/);
    expect((await mutiny("frobnicate")).code).toBe(2);
    expect(modelIdForPath("C:\\a\\Small Office.model.json")).toBe("small-office");
  });
});

describe("mutiny run: check, preview, then --apply", () => {
  it.each([false, true])("returns a read-only report without saving (apply=%s)", async (apply) => {
    const file = at("report-" + String(apply) + ".model.json");
    expect((await mutiny("new", file)).code).toBe(0);
    const before = readFileSync(file);
    writeFileSync(file + ".bak", "original backup");
    const result = await mutiny("run", "source-intake-review", "--model", file, "--values", '{"preview_sample_sheet":false}', "--json", ...(apply ? ["--apply"] : []));
    expect(result.code).toBe(0);
    expect(json(result)).toMatchObject({ status: "reported", file, nothing_changed: true });
    expect(JSON.stringify(json(result).report)).toContain("Synthetic source intake review");
    expect(readFileSync(file)).toEqual(before);
    expect(readFileSync(file + ".bak", "utf8")).toBe("original backup");
  }, 60_000);

  it("previews by default and writes nothing", async () => {
    await mutiny("new", at("run.model.json"));
    writeFileSync(at("one-wall.ts"), ONE_WALL.replace("{ levels: true }", "{ levels: true, kinds: ['wall'], }"));
    const before = readFileSync(at("run.model.json"), "utf8");
    const r = await mutiny("run", at("one-wall.ts"), "--model", at("run.model.json"), "--json");
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ status: "previewed", label: "One wall on Level 1", steps: 1, changes: { creates: 1 }, nothing_changed: true });
    expect(json(r)).not.toHaveProperty("apply_with");
    expect(readFileSync(at("run.model.json"), "utf8")).toBe(before);
    expect(existsSync(at("run.model.json.bak"))).toBe(false);
  }, 60_000);

  it("keeps a part program out of the model file even with --apply", async () => {
    const file = at("equipment.model.json");
    await mutiny("new", file);
    const before = readFileSync(file, "utf8");
    const result = await mutiny("run", "equipment-assembly", "--model", file, "--apply", "--json");
    expect(result.code).toBe(1);
    expect(json(result)).toMatchObject({ status: "refused", kind: "part_types", nothing_changed: true });
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(existsSync(file + ".bak")).toBe(false);
  }, 60_000);

  it("--apply writes the model and keeps the file before as .bak", async () => {
    const before = readFileSync(at("run.model.json"), "utf8");
    const r = await mutiny("run", at("one-wall.ts"), "--model", at("run.model.json"), "--apply");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Saved .*revision 0 → 1/);
    const after = modelAt(at("run.model.json"));
    expect(after.revision).toBe(1);
    expect(kinds(after).filter((k) => k === "wall")).toHaveLength(1);
    expect(readFileSync(at("run.model.json.bak"), "utf8")).toBe(before);
  }, 60_000);

  it("a script the kernel refuses exits 1 and leaves the file as it was", async () => {
    writeFileSync(at("bad-level.ts"), NO_SUCH_LEVEL);
    const before = readFileSync(at("run.model.json"), "utf8");
    const r = await mutiny("run", at("bad-level.ts"), "--model", at("run.model.json"), "--apply");
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/is unchanged/);
    expect(r.out).toMatch(/Level 9/);
    expect(readFileSync(at("run.model.json"), "utf8")).toBe(before);
  }, 60_000);

  it("a check finding prints the one step that fixes it (next)", async () => {
    const file = at("no-kind.model.json");
    expect((await mutiny("new", file)).code).toBe(0);
    writeFileSync(at("no-kind.ts"), ONE_WALL.replace('  kind: "layout",\n', ""));
    const before = readFileSync(file, "utf8");
    const r = await mutiny("run", at("no-kind.ts"), "--model", file);
    expect(r.code).toBe(1);
    expect(r.out).toContain('next: kind: "part" | "layout" | "route"');
    const j = await mutiny("run", at("no-kind.ts"), "--model", file, "--json");
    expect(json(j)).toMatchObject({ status: "failed", stage: "bim_check_output", checked: { next: 'kind: "part" | "layout" | "route"' } });
    expect(readFileSync(file, "utf8")).toBe(before);
  }, 60_000);

  it("points runtime refusals to the local source line after the script host closes", async () => {
    const file = at("runtime.model.json");
    const source = at("runtime.ts");
    expect((await mutiny("new", file)).code).toBe(0);
    writeFileSync(source, ONE_WALL.replace('ctx.label("One wall on Level 1");', 'throw new Error("Inspect this line");'));
    const before = readFileSync(file, "utf8");
    const advice = `Inspect ${JSON.stringify(source)} at line 7.`;
    const human = await mutiny("run", source, "--model", file);
    expect(human.code).toBe(1);
    expect(human.out).toContain(`next: ${advice}`);
    const structured = await mutiny("run", source, "--model", file, "--json");
    expect(json(structured)).toMatchObject({ status: "failed", preview: { next: advice }, nothing_changed: true });
    expect(human.out + structured.out).not.toMatch(/script_id|bim_script_reference/);
    expect(readFileSync(file, "utf8")).toBe(before);
  }, 60_000);

  it("takes an example by name", async () => {
    await mutiny("new", at("riser.model.json"));
    const r = await mutiny("run", "plumbing-riser", "--model", at("riser.model.json"), "--apply", "--json");
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ status: "saved" });
    expect(kinds(modelAt(at("riser.model.json")))).toContain("run_segment");
  }, 120_000);
});

describe("mutiny check: an exit code for CI", () => {
  it("passes a clean model", async () => {
    const r = await mutiny("check", at("office.model.json"), "--json");
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ status: "pass", model_checks: { total: 0 }, coordination: { by_severity: { error: 0 } } });
  });

  it("fails a model with an open issue, and names it", async () => {
    // A routed conduit with one segment tilted 5 mm, as an older model or an import leaves it (the dev server's open-issue model).
    installFirstPartyAddOns();
    let m = starterModel("tilted");
    const route: Command = { type: "route_run", idPrefix: "bad", levelId: "level-1", domain: "conduit", size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" }, elevationMm: 2743.2, system: { id: "sys-pwr", kind: "power", name: "Power 1" }, points: [{ x: 0, y: 0 }, { x: 6096, y: 0 }] };
    const routed = executeCommand(m, route);
    if (!routed.ok) throw new Error(routed.error.message);
    m = { ...routed.model, revision: asRevision(1) };
    const seg = m.elements["bad-s1"] as RunSegment;
    m = { ...m, elements: { ...m.elements, [seg.id]: { ...seg, end: { ...seg.end, z: seg.end.z + 5 } } } };
    writeFileSync(at("tilted.model.json"), JSON.stringify(m));
    const r = await mutiny("check", at("tilted.model.json"));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Model checks: [1-9]\d* open issue/);
    expect(r.out).toMatch(/^FAIL: /m);
  });

  it("refuses a ruleset it doesn't know", async () => {
    expect((await mutiny("check", at("office.model.json"), "--ruleset", "everything")).code).toBe(2);
  });

  it("points to the last page at the clash limit and explains named scope", async () => {
    installFirstPartyAddOns();
    const grid = crossingGridModel("large-grid", 77); // 13 × 77 = 1001
    writeFileSync(at("large-grid.model.json"), modelFileText(grid));
    const first = await mutiny("check", at("large-grid.model.json"), "--max", "1000");
    expect(first.out.match(/\[clash-hard\]/g)).toHaveLength(1000);
    expect(first.out).toContain('1 more. For the next page, use checks.clashReport(ctx, { ruleset: "coordination", offset: 1000 }');
    expect(first.out).not.toContain("List more with --max");
    expect(evaluateClashReport(grid, { ruleset: "coordination", offset: 1000 })).toMatchObject({ shown: 1, total: 1001 });
    const named = evaluateClashReport(grid, { scope: "touched", ids: ["duct-01-s1"], involving: true }, ["L1"]);
    expect(named.total).toBe(77);
    expect(named.warning).toContain("supplied ids replace the edited elements");
  }, 60_000);

  it("check lists every finding of a long list with --max, and says how many it left out", async () => {
    writeFileSync(at("grid.model.json"), modelFileText(crossingGridModel("grid")));
    const some = await mutiny("check", at("grid.model.json"));
    expect(some.out.match(/\[clash-hard\]/g)).toHaveLength(50);
    expect(some.out).toContain("  210 more. List more with --max.");
    const all = await mutiny("check", at("grid.model.json"), "--max", "300");
    expect(all.out.match(/\[clash-hard\]/g)).toHaveLength(260);
    expect(all.out).not.toContain("more. List more");
  }, 60_000);
});

describe("mutiny export ifc and render sheet", () => {
  // Run the full example once. Mutations get their own snapshots so even
  // individually selected tests never depend on a previous test's output.
  beforeAll(async () => {
    expect((await mutiny("new", at("interchange.model.json"), "--example", "ifc-interchange-architecture")).code).toBe(0);
  }, 120_000);

  function copyExchangeModel(file: string): void {
    const model = modelAt(at("interchange.model.json"));
    writeFileSync(file, JSON.stringify({ ...model, modelId: modelIdForPath(file) }));
  }

  it("writes IFC 4.3 that reads back whole", async () => {
    const r = await mutiny("export", "ifc", at("office.model.json"), "--out", at("office.ifc"), "--name", "Small office");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/on 2 storeys, 6 spaces/);
    const file = readStep(readFileSync(at("office.ifc"), "utf8"));
    expect(file.schemas).toEqual(["IFC4X3_ADD2"]);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCBUILDINGSTOREY: 2, IFCWALL: 12, IFCSPACE: 6 });
    expect(readFileSync(at("office.ifc"), "utf8")).toContain("2026-12-01T00:00:00");
  });

  it("writes native IFC4 services and terrain with the target's point-list layout", async () => {
    const file = at("services-site.model.json");
    const target = at("services-site.ifc");
    const baseline = at("services-site-default.ifc");
    expect((await mutiny("new", file, "--example", "ifc-interchange-services-site")).code).toBe(0);
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", target, "--json");
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(json(result)).toMatchObject({ status: "written", report: { schema: "IFC4", counts: { elements: 10, systems: 3, ports: 18 }, warnings: [] } });
    const file4 = readStep(readFileSync(target, "utf8"));
    expect(file4.schemas).toEqual(["IFC4"]);
    expect(danglingReferences(file4)).toEqual([]);
    expect(entityCounts(file4)).toMatchObject({ IFCDUCTSEGMENT: 3, IFCDUCTFITTING: 2, IFCPIPESEGMENT: 3, IFCPIPEFITTING: 1, IFCGEOGRAPHICELEMENT: 1, IFCRELCONNECTSPORTS: 6 });
    const pointListLayout = (model: typeof file4) => [...model.entities.values()].filter((row) => row.type === "IFCCARTESIANPOINTLIST3D").map((row) => row.args.length);
    expect(pointListLayout(file4)).toEqual([1, 1, 1, 1, 1]);
    expect((await mutiny("export", "ifc", file, "--out", baseline)).code).toBe(0);
    const file43 = readStep(readFileSync(baseline, "utf8"));
    expect(file43.schemas).toEqual(["IFC4X3_ADD2"]);
    expect(pointListLayout(file43)).toEqual([2, 2, 2, 2, 2]);
  }, 120_000);

  it("refuses an IFC4 run that loses a reciprocal link and an unsupported map unit", async () => {
    const file = at("services-site.model.json");
    if (!existsSync(file)) expect((await mutiny("new", file, "--example", "ifc-interchange-services-site")).code).toBe(0);
    const model = modelAt(file);
    const start = model.elements["b08-offset-s1"];
    const site = model.elements.site;
    if (start?.kind !== "run_segment" || site?.kind !== "site" || !site.crs) throw new Error("Missing synthetic MEP/site fixture.");
    const glitches = [
      { change: { [start.id]: { ...start, links: {} } }, error: "not a reciprocal" },
      { change: { [site.id]: { ...site, crs: { ...site.crs, linearUnit: "ftUS" } } }, error: "needs a named metre CRS" },
    ];
    for (const [i, { change, error }] of glitches.entries()) {
      const bad = at(`services-site-refused-${i}.model.json`);
      const target = at(`services-site-refused-${i}.ifc`);
      writeFileSync(bad, JSON.stringify({ ...model, elements: { ...model.elements, ...change } }));
      const result = await mutiny("export", "ifc", bad, "--schema", "IFC4", "--out", target);
      expect(result.code).toBe(1);
      expect(result.err).toContain(error);
      expect(existsSync(target)).toBe(false);
    }
  }, 120_000);

  it("writes an explicit bounded IFC4 graph from the native architecture example", async () => {
    const file = at("interchange.model.json");
    const output = at("interchange.ifc");
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output, "--json");
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(json(result)).toMatchObject({ status: "written", report: { schema: "IFC4", counts: { elements: 3 }, warnings: [] } });
    const parsed = readStep(readFileSync(output, "utf8"), true);
    expect(parsed.schemas).toEqual(["IFC4"]);
    expect(danglingReferences(parsed)).toEqual([]);
    expect(entityCounts(parsed)).toMatchObject({ IFCWALL: 1, IFCDOOR: 1, IFCWINDOW: 1, IFCOPENINGELEMENT: 2, IFCRELVOIDSELEMENT: 2, IFCRELFILLSELEMENT: 2 });
  }, 120_000);

  it.each(["wall", "door", "window"])("keeps the output intact when %s names two storeys", async (kind) => {
    const file = at(kind + ".model.json");
    const dest = at(kind + ".ifc");
    copyExchangeModel(file);
    const model = modelAt(file);
    const door = model.elements["exchange-door"];
    const id = kind === "wall" && door?.kind === "opening" ? door.hostId : "exchange-" + kind;
    expect(model.elements[id]).toBeDefined();
    const lower = starterModel("lower").elements["level-1"];
    expect(lower).toMatchObject({ kind: "level", elevationMm: 0 });
    expect(model.elements["exchange-level"]).toMatchObject({ kind: "level", elevationMm: 3200 });
    const write = (levelId: string) => {
      writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, "level-1": lower, [id]: { ...model.elements[id], levelId } } }));
      return mutiny("export", "ifc", file, "--schema", "IFC4", "--out", dest);
    };
    expect((await write("exchange-level")).code).toBe(0);
    const prior = readFileSync(dest);
    const refused = await write("level-1");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("conflicting storeys");
    expect(readFileSync(dest)).toEqual(prior);
  }, 120_000);

  it("preserves the source model when the IFC output is another spelling of the same path", async () => {
    const file = at("preserve.model.json");
    copyExchangeModel(file);
    const before = readFileSync(file);
    for (const schema of ["IFC4", "IFC4X3_ADD2"]) {
      const result = await mutiny("export", "ifc", file, "--schema", schema, "--out", dir + "/./preserve.model.json");
      expect(result.code).toBe(1);
      expect(result.err).toContain("input model");
      expect(readFileSync(file)).toEqual(before);
    }
    const sink = { out: [] as string[], err: [] as string[] };
    const writeFile = jest.fn();
    const host = io({ sameFile: async () => true, writeFile }, sink);
    expect(await runMutiny(["export", "ifc", file, "--out", at("alias.ifc")], host)).toBe(1);
    expect(writeFile).not.toHaveBeenCalled();
    expect(sink.err.join(" ")).toContain("input model");
  });

  it("exports a wall with a fitted recess in IFC4 and still refuses unreadable cuts", async () => {
    const file = at("recess.model.json");
    const dest = at("recess.ifc");
    copyExchangeModel(file);
    const model = modelAt(file);
    const wall = Object.values(model.elements).find((el) => el.kind === "wall");
    if (!wall) throw new Error("Expected a wall");
    const recess = { id: "r", kind: "recess", face: "left", fromMm: 100, toMm: 600, bottomMm: 0, topMm: 1000, depthMm: 50 };
    const write = (more: object) => {
      writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, [wall.id]: { ...wall, ...more } } }));
      return mutiny("export", "ifc", file, "--schema", "IFC4", "--out", dest);
    };
    const exported = await write({ cuts: [recess] });
    expect(exported.code).toBe(0);
    const step = readStep(readFileSync(dest, "utf8"));
    expect(danglingReferences(step)).toEqual([]);
    const recessOpenings = [...step.entities.values()].filter((e) => e.type === "IFCOPENINGELEMENT" && e.args[8]?.kind === "enum" && e.args[8].value === "RECESS");
    expect(recessOpenings).toHaveLength(1);
    expect((await write({ cuts: [{ id: "g", kind: "groove" }] })).err).toContain(`${wall.id} has a cut that can't be read`);
    const { depthMm: _depth, ...missing } = recess;
    const unread = await write({ cuts: [missing] });
    expect(unread.code).toBe(1);
    expect(unread.err).toContain(`${wall.id} has a cut that can't be read`);
    expect((await write({ cuts: [{ ...recess, depthMm: 4 }] })).code).toBe(0);
    // A recess that doesn't meet the wall changes nothing.
    expect((await write({ cuts: [{ ...recess, bottomMm: 90000, topMm: 91000 }] })).code).toBe(0);
  });

  it.each(["start", "end"] as const)("refuses a conflicting wall %s in the saved line placement before replacing the IFC", async (end) => {
    const file = at("offset-" + end + ".model.json");
    const dest = at("offset-" + end + ".ifc");
    copyExchangeModel(file);
    const model = modelAt(file);
    const wall = Object.values(model.elements).find((el) => el.kind === "wall");
    if (!wall || wall.placement?.kind !== "line") throw new Error("Expected a straight wall");
    const placement = { ...wall.placement, [end]: { ...wall.placement[end], x: wall.placement[end].x + 500 } };
    writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, [wall.id]: { ...wall, placement } } }));
    writeFileSync(dest, "previous IFC");
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", dest);
    expect(result.code).toBe(1);
    expect(result.err).toContain("conflicting wall and placement endpoints");
    expect(readFileSync(dest, "utf8")).toBe("previous IFC");
  });

  it("rejects conflicting schema options before touching the output", async () => {
    const dest = at("ambiguous.ifc");
    writeFileSync(dest, "keep");
    for (const [first, second] of [["IFC4", "IFC4X3_ADD2"], ["IFC4X3_ADD2", "IFC4"]] as const) {
      const result = await mutiny("export", "ifc", at("office.model.json"), "--out", dest, "--schema", first, "--schema", second);
      expect(result.code).toBe(2);
      expect(result.err).toContain("--schema");
      expect(readFileSync(dest, "utf8")).toBe("keep");
    }
  });

  it("applies the same IFC schema selection and no-overwrite rule to downloaded snapshots", async () => {
    const file = at("remote-witness.model.json");
    const output = at("remote.ifc");
    copyExchangeModel(file);
    const origin = "https://example.test";
    jest.replaceProperty(process, "env", { MUTINYBIM_SERVER: origin, MUTINYBIM_TOKEN: "fixture" });
    jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (url === origin + "/cli/account") return Response.json({ name: "Tester", scope: "cli:read", models: [] });
      if (url === origin + "/cli/snapshot?model=remote-witness") return new Response(readFileSync(file, "utf8"));
      if (url === origin + "/cli/snapshot?model=office") return new Response(readFileSync(at("office.model.json"), "utf8"));
      throw new Error("Unexpected remote request");
    });
    const run = (model: string, ...options: string[]) => mutiny("export", "ifc", "--model", model, "--out", output, ...options);
    expect((await run("office")).code).toBe(0);
    expect(readStep(readFileSync(output, "utf8")).schemas).toEqual(["IFC4X3_ADD2"]);
    expect((await run("remote-witness", "--schema", "IFC4")).code).toBe(0);
    const prior = readFileSync(output);
    expect(readStep(prior.toString("utf8")).schemas).toEqual(["IFC4"]);
    const model = modelAt(file);
    const id = "exchange-door";
    writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, "level-1": starterModel("lower").elements["level-1"], [id]: { ...model.elements[id], levelId: "level-1" } } }));
    const inconsistent = await run("remote-witness", "--schema", "IFC4");
    expect(inconsistent.code).toBe(1);
    expect(inconsistent.err).toContain("bounded IFC4 profile");
    expect(inconsistent.err).not.toContain(id);
    expect(readFileSync(output)).toEqual(prior);
    const refused = await run("office", "--schema", "IFC4");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("bounded IFC4 profile");
    expect(readFileSync(output)).toEqual(prior);
  }, 120_000);

  it("never writes or replaces a target when the selected IFC4 profile can't cover the source", async () => {
    const file = at("office.model.json");
    const output = at("unsupported.ifc");
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/outside the wall, hosted door and hosted window profile/);
    expect(existsSync(output)).toBe(false);
    writeFileSync(output, "previous report");
    expect((await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output)).code).toBe(1);
    expect(readFileSync(output, "utf8")).toBe("previous report");
    expect((await mutiny("export", "ifc", file, "--schema", "IFC2X3", "--out", output)).code).toBe(2);
  });

  it("keeps IFC4 project and building names exact or preserves the previous file", async () => {
    const file = at("named.model.json");
    const dest = at("named.ifc");
    copyExchangeModel(file);
    const name = "N".repeat(255);
    const sentinel = Buffer.from([0, 255, 42]);
    writeFileSync(dest, sentinel);
    const run = (label: string, ...args: string[]) => mutiny("export", "ifc", file, "--out", dest, "--name", label, ...args);
    const refused = await run(name + "Z", "--schema", "IFC4");
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/project name/i);
    expect(readFileSync(dest)).toEqual(sentinel);
    expect((await run(name, "--schema", "IFC4")).code).toBe(0);
    const text = readFileSync(dest, "utf8");
    for (const row of ["IFCPROJECT(", "IFCBUILDING("]) {
      expect(text.split("\n").find(line => line.includes(row))).toContain(`'${name}'`);
    }
    expect((await run(name + "Z")).code).toBe(0);
    expect(readStep(readFileSync(dest, "utf8")).schemas).toEqual(["IFC4X3_ADD2"]);
  }, 120_000);

  it("refuses options for a different export format before touching local files", async () => {
    const file = at("office.model.json");
    const output = at("prior.ifc");
    writeFileSync(output, "prior");
    for (const extra of [["--selection", "missing.json"], ["--revision", "999"], ["--apply"], ["second.model.json"]]) {
      expect((await mutiny("export", "ifc", file, "--out", output, ...extra)).code).toBe(2);
      expect(readFileSync(output, "utf8")).toBe("prior");
    }
    const zip = at("never.zip");
    const result = await mutiny("export", "quantities", at("missing.model.json"), "--revision", "1", "--sheet", "A", "--schedule", "B", "--out", zip, "--schema", "IFC4");
    expect(result.code).toBe(2);
    expect(existsSync(zip)).toBe(false);
  });

  it("refuses unpaired surrogates in IFC4 file headers and preserves valid pairs", async () => {
    const file = at("header.model.json");
    copyExchangeModel(file);
    const model = modelAt(file);
    const opts = { model, timeStamp: "2026-12-04T00:00:00Z", project: { id: model.modelId, name: "House" } };
    for (const key of ["author", "organization", "fileName", "timeStamp"]) {
      expect(() => exportIfc4Architecture({ ...opts, [key]: "bad\uD800" })).toThrow(/FILE_NAME.*unpaired surrogate/);
    }
    const result = exportIfc4Architecture({ ...opts, author: "Builder 🏠" });
    expect(result.text).toContain("Builder \\X4\\0001F3E0\\X0\\");
  });

  it("validates the composed IFC4 building label, including the space after the number", async () => {
    const file = at("numbered.model.json");
    copyExchangeModel(file);
    const model = modelAt(file);
    const write = (name: string, number = "P") => exportIfc4Architecture({ model, timeStamp: "2026-12-04T00:00:00Z",
      project: { id: model.modelId, number, name } });
    const name = "N".repeat(253);
    expect(write(name).text).toContain(`'P ${name}'`);
    expect(() => write(name + "Z")).toThrow(/building name/i);
    expect(() => write("A", " ".repeat(256))).toThrow(/project number/i);
  }, 120_000);

  it("refuses an unpaired surrogate in an IFC4 opening mark and round-trips a valid pair", async () => {
    const file = at("unicode-mark.model.json");
    const dest = at("unicode-mark.ifc");
    copyExchangeModel(file);
    const model = modelAt(file);
    const door = model.elements["exchange-door"];
    if (door?.kind !== "opening") throw new Error("Missing exchange door.");
    const run = (mark: string) => {
      writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, [door.id]: { ...door, mark } } }));
      return mutiny("export", "ifc", file, "--schema", "IFC4", "--out", dest);
    };
    const sentinel = Buffer.from([0, 255, 42]);
    writeFileSync(dest, sentinel);
    for (const code of [0xd800, 0xdc00]) {
      const refused = await run("D-" + String.fromCharCode(code));
      expect(refused.code).toBe(1);
      expect(refused.err).toMatch(/unpaired surrogate/i);
      expect(readFileSync(dest)).toEqual(sentinel);
    }
    const mark = "D-" + String.fromCodePoint(0x1f6aa);
    expect((await run(mark)).code).toBe(0);
    const text = readFileSync(dest, "utf8");
    expect(text).toContain("\\X4\\0001F6AA\\X0\\");
    const step = readStep(text, true);
    const exported = [...step.entities.values()].find((el) => el.type === "IFCDOOR");
    for (const slot of [2, 7]) expect(exported?.args[slot]).toEqual({ kind: "string", value: mark });
  }, 120_000);

  it("refuses IFC4 label loss and openings detached from the authored wall before writing", async () => {
    const file = at("labels.model.json");
    copyExchangeModel(file);
    const model = modelAt(file);
    const door = model.elements["exchange-door"];
    const wall = door?.kind === "opening" ? model.elements[door.hostId] : undefined;
    if (door?.kind !== "opening" || wall?.kind !== "wall") throw new Error("Missing exchange witness.");
    const dest = at("labels.ifc");
    for (const [el, reason] of [
      [{ ...door, mark: "D".repeat(256) }, /opening mark/i],
      [{ ...wall, wallType: "W".repeat(256) }, /wall type/i],
      [{ ...door, position: { ...door.position, x: door.position.x + 1000 } }, /host line/i],
      [{ ...door, width: 5000 }, /wall bounds/i],
      [{ ...door, height: 4000 }, /wall bounds/i],
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, [el.id]: el } }));
      const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", dest);
      expect(result.code).toBe(1);
      expect(result.err).toMatch(reason);
      expect(existsSync(dest)).toBe(false);
    }
  }, 120_000);

  it("keeps supported imported storey names exact and refuses truncation before replacing the output", async () => {
    const source = at("interchange.model.json");
    const template = modelAt(source);
    const prefix = "S".repeat(254);
    const dest = at("imported-storeys.ifc");
    const model = { ...template, elements: {} };
    const createSnapshot = (name: string, names: readonly [string, string]) => {
      // The import planner accepts long names on saved native levels; create_level has a shorter editor-input limit.
      const text = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Synthetic'),'2;1');
FILE_NAME('storeys.ifc','2026-12-12T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCBUILDINGSTOREY('08lMWXZ8bGBuAnmcrzAktd',$,'${names[0]}',$,$,$,$,$,.ELEMENT.,$);
#2=IFCCARTESIANPOINT((0.,0.,8.4));
#3=IFCAXIS2PLACEMENT3D(#2,$,$);
#4=IFCLOCALPLACEMENT($,#3);
#5=IFCBUILDINGSTOREY('0vvnr_qUrT9v3o$r7mbA7X',$,'${names[1]}',$,$,#4,$,$,.ELEMENT.,$);
ENDSEC;
END-ISO-10303-21;`;
      const plan = importIfc(text, { model, referenceId: "storey-source", sourceKey: "storeys", sourceId: "storeys", label: "Synthetic storeys", disciplines: ["architecture"] });
      const levels = plan.records.filter((el) => el.kind === "level");
      expect(levels.map((level) => level.name)).toEqual(names);
      let snapshot: ModelState = { ...model, elements: Object.fromEntries(levels.map((level) => [level.id, level])) };
      for (const [i, level] of levels.entries()) {
        const wall = withUpgradePolicy(() => true, () => executeCommand(snapshot, commandSchema.parse({
          type: "create_element", elementId: `wall-${i}`, levelId: level.id, kind: "wall",
          placement: { kind: "line", start: { x: 0, y: i * 4000 }, end: { x: 3000, y: i * 4000 } },
          size: { heightMm: 2700, thicknessMm: 150 },
        })));
        if (!wall.ok) throw new Error(wall.error.message);
        snapshot = wall.model;
      }
      writeFileSync(at(name), JSON.stringify(snapshot));
      return at(name);
    };
    const storeyNames = () => Array.from(readFileSync(dest, "utf8").matchAll(/IFCBUILDINGSTOREY\('[^']+',\$,'([^']+)'/g), (match) => match[1]);
    const long = createSnapshot("imported-long.model.json", [prefix + "ZX", prefix + "ZY"]);
    const sentinel = Buffer.from([0x00, 0x49, 0x46, 0x43, 0xff]);
    writeFileSync(dest, sentinel);
    const result = await mutiny("export", "ifc", long, "--schema", "IFC4", "--out", dest);
    expect(result.code).toBe(1);
    expect(result.err).toContain("cannot be written without truncating its name");
    expect(readFileSync(dest)).toEqual(sentinel);

    const boundary = createSnapshot("imported-boundary.model.json", [prefix + "A", prefix + "B"]);
    expect((await mutiny("export", "ifc", boundary, "--schema", "IFC4", "--out", dest)).code).toBe(0);
    expect(storeyNames()).toEqual([prefix + "A", prefix + "B"]);
    expect(entityCounts(readStep(readFileSync(dest, "utf8")))).toMatchObject({ IFCBUILDINGSTOREY: 2, IFCWALL: 2 });

    expect((await mutiny("export", "ifc", long, "--out", dest)).code).toBe(0);
    expect(readStep(readFileSync(dest, "utf8")).schemas).toEqual(["IFC4X3_ADD2"]);
    expect(storeyNames()).toEqual([prefix + "Z", prefix + "Z"]);
  }, 120_000);

  it("refuses to silently drop surrounding site massing in the bounded IFC4 profile", async () => {
    const source = at("interchange.model.json");
    const model = modelAt(source);
    const site = model.elements.site;
    if (site?.kind !== "site") throw new Error("Missing synthetic site.");
    const file = at("interchange-massing.model.json");
    const output = at("interchange-massing.ifc");
    const visualContext = { surroundingMassing: [{
      id: "adjacent", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 0, y: 4000 }], heightMm: 3000,
    }] };
    writeFileSync(file, JSON.stringify({ ...model, elements: { ...model.elements, site: { ...site, visualContext } } }));
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/site data beyond the local.shared transform/);
    expect(existsSync(output)).toBe(false);
  });

  it("refuses an IFC 4.3-only door operation even though the default writer supports it", async () => {
    const model = modelAt(at("interchange.model.json"));
    const door = model.elements["exchange-door"];
    if (door?.kind !== "opening") throw new Error("Missing synthetic door.");
    const file = at("interchange-ifc43-only.model.json");
    const output = at("interchange-ifc43-only.ifc");
    writeFileSync(file, JSON.stringify({
      ...model,
      elements: { ...model.elements, [door.id]: { ...door, values: { ...door.values, "architecture.door_operation": "LIFTING_VERTICAL_LEFT" } } },
    }));
    const bounded = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output);
    expect(bounded.code).toBe(1);
    expect(bounded.err).toContain('door operation "LIFTING_VERTICAL_LEFT" outside the IFC4 profile');
    expect(existsSync(output)).toBe(false);
    expect((await mutiny("export", "ifc", file, "--schema", "IFC4X3_ADD2", "--out", output)).code).toBe(0);
    expect(readFileSync(output, "utf8")).toContain(".LIFTING_VERTICAL_LEFT.");
  });

  it("does not silently re-home an otherwise valid wall whose storey is missing", async () => {
    const model = modelAt(at("interchange.model.json"));
    const elements = Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== "exchange-level"));
    const file = at("interchange-missing-storey.model.json");
    const output = at("interchange-missing-storey.ifc");
    writeFileSync(file, JSON.stringify({ ...model, elements }));
    const result = await mutiny("export", "ifc", file, "--schema", "IFC4", "--out", output);
    expect(result.code).toBe(1);
    expect(result.err).toContain("does not name an existing storey");
    expect(existsSync(output)).toBe(false);
  });

  it("renders a sheet, by number or id, to SVG, PNG and PDF", async () => {
    const unnamed = at("unnamed.model.json");
    writeFileSync(unnamed, JSON.stringify({ ...modelAt(at("office.model.json")), modelId: "internal-412" }));
    expect((await mutiny("render", "sheet", "A-101", "--model", unnamed, "--out", at("a101.svg"))).code).toBe(0);
    const svg = readFileSync(at("a101.svg"), "utf8");
    expect(svg).toMatch(/^<svg[\s\S]*A-101[\s\S]*<\/svg>\s*$/);
    expect(svg).not.toMatch(/internal-412|Building Model/i);
    expect((await mutiny("render", "sheet", "a-101", "--model", at("office.model.json"), "--out", at("a101.png"), "--dpi", "40")).code).toBe(0);
    expect([...readFileSync(at("a101.png")).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const id = Object.values(modelAt(at("office.model.json")).elements).find((e) => e.kind === "sheet" && "number" in e && e.number === "A-102")?.id ?? "";
    expect((await mutiny("render", "sheet", id, "--model", at("office.model.json"), "--out", at("a102.pdf"))).code).toBe(0);
    expect(readFileSync(at("a102.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
  }, 60_000);

  it("names the sheets there are when the one asked for isn't", async () => {
    const r = await mutiny("render", "sheet", "Z-999", "--model", at("office.model.json"), "--out", at("z.svg"));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no sheet Z-999\. Its sheets: A-101 \(Level 1 floor plan\), A-102/);
  });
});

describe("mutiny mcp: the tool server on a model file", () => {
  it.each([false, true])("retries the model write and verifies the reopened file (stale bytes: %s)", async stale => {
    const filePath = at(stale ? "stale/served.model.json" : "served.model.json");
    await mutiny("new", filePath);
    const before = readFileSync(filePath, "utf8");
    let stop: () => void = () => {};
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const err: string[] = [];
    let writes = 0;
    let readbacks = 0;
    const serving = runMutiny(["mcp", filePath, "--http", "--port", "0", "--approve", "auto"], io({
      untilStopped: () => stopped,
      async readFileIfExists(file) {
        if (file === filePath && writes === 2) {
          readbacks++;
          if (stale) return new TextEncoder().encode(before);
        }
        return existsSync(file) ? new Uint8Array(await readFile(file)) : null;
      },
      async writeFile(file, bytes) {
        if (file === filePath && ++writes === 1) throw new Error("file temporarily unavailable");
        await writeFile(file, bytes);
      },
    }, { out: [], err }));
    const started = Date.now();
    while (!err.some((l) => /serving .* at http/.test(l))) {
      if (Date.now() - started > 30_000) throw new Error(`mutiny mcp didn't start: ${err.join("\n")}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    const url = /at (http:\/\/\S+\/mcp)/.exec(err.join("\n"))?.[1] ?? "";
    const client = new Client({ name: "mutiny-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      const tools = (await client.listTools()).tools.map((t) => t.name);
      expect(tools.length).toBeLessThanOrEqual(CORE_TOOL_BUDGET);
      const other = await client.callTool({ name: "bim_model_summary", arguments: { model_id: "demo" } });
      expect(other).toMatchObject({ isError: true, content: [{ text: 'There is no model "demo" on this server. Use "served".' }] });
      expect(readFileSync(filePath, "utf8")).toBe(before);
      const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "{}") as Record<string, unknown>;
      const preview = await call("bim_run_script", { model_id: "served", script: { source: ONE_WALL, reads: { levels: true } } });
      expect(preview.status).toBe("previewed");
      expect(readFileSync(filePath, "utf8")).toBe(before);
      const applied = await call("bim_apply_output", (preview.apply_with as { args: Record<string, unknown> }).args);
      expect(applied.status).toBe("saved");
      expect(writes).toBe(2);
      expect(readbacks).toBe(1);
      if (stale) {
        expect(applied.verification).toBeUndefined();
        expect(applied.verification_note).toContain("Rev 0");
      } else {
        expect(applied.verification).toMatchObject({
          verdict: "verified", evidence: { source: "saved_file", model_id: "served", saved_revision: 1, read_revision: 1 },
        });
      }
    } finally {
      await client.close();
      stop();
    }
    expect(await serving).toBe(0);
    const saved = modelAt(filePath);
    expect(saved.revision).toBe(1);
    expect(kinds(saved)).toContain("wall");
    expect(readFileSync(filePath + ".bak", "utf8")).toBe(before);
  }, 90_000);

  it("a free move on a model file stays not proven, and the reference says why", async () => {
    const box = (id: string, y: number) => ({
      [`${id}-type`]: { id: `${id}-type`, kind: "part_type", version: 1, authoredRev: {}, definition: { familyName: id, typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
        geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } },
      [id]: { id, kind: "part", version: 1, authoredRev: {}, typeId: `${id}-type`, levelId: "level-1", position: { x: 0, y }, offsetMm: 0, rotationDeg: 0, mark: id, values: {} },
    });
    const model = starterModel("slide");
    const filePath = at("slide.model.json");
    writeFileSync(filePath, modelFileText({ ...model, elements: { ...model.elements, ...box("cart", 0), ...box("post", 2000) } } as unknown as ModelState));
    let stop: () => void = () => {};
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const err: string[] = [];
    const serving = runMutiny(["mcp", filePath, "--http", "--port", "0", "--read-only"], io({ untilStopped: () => stopped }, { out: [], err }));
    const started = Date.now();
    while (!err.some((l) => /serving .* at http/.test(l))) {
      if (Date.now() - started > 30_000) throw new Error(`mutiny mcp didn't start: ${err.join("\n")}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    const client = new Client({ name: "mutiny-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(/at (http:\/\/\S+\/mcp)/.exec(err.join("\n"))?.[1] ?? "")));
      const text = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "";
      const source = `import { checks, defineScript, units } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, async run(ctx) {
  const answer = await checks.move(ctx, { partId: "cart", kind: "slide", localAxis: [1, 0, 0], from: units.mm(0), to: units.mm(4000) });
  ctx.report("cart", { state: answer.state, unresolved: answer.unresolved });
} });`;
      const ran = JSON.parse(await text("bim_run_script", { model_id: "slide", script: { source, reads: { all: true } } })) as { report?: { value: unknown }[] };
      expect(ran.report?.[0]?.value).toEqual({ state: "not-proven", unresolved: ["$linked-inventory"] });
      expect(await text("bim_script_reference", { topic: "checks.move" })).toContain("A model file opened with `mutiny mcp`");
    } finally {
      await client.close();
      stop();
    }
    expect(await serving).toBe(0);
  }, 90_000);

  it("refuses mutinybim-mcp's --model and --model-server: the file is the model", async () => {
    expect((await mutiny("mcp", at("served.model.json"), "--model", "other")).code).toBe(2);
  });
});

test.each([
  ["run", "cli:member:demo", "mutiny auth login --model demo --member"],
  ["run", "cli:branch:demo~copy_A", "mutiny auth login --model demo --branch copy_A"],
  ["info", "cli:branch:demo~copy_A", "mutiny auth login"],
  ["run", "native:member", "mutiny auth login --native --member"],
])("recovery suggests the grant needed for %s with %s", async (action, scope, login) => {
  const { credential } = await import("../src/login");
  jest.replaceProperty(process, "env", {});
  const origin = "https://example.test";
  const keychain = jest.fn(async (_account: string, _operation: string): Promise<string | null> => null);
  expect(await credential(origin, action, scope, jest.fn(), keychain)).toEqual({
    kind: "login", message: `Run ${login} first. Keep the same --server value.`,
  });
  expect(keychain.mock.calls).toEqual([[scope === "native:member" ? origin + "/native" : origin, "get"]]);
});

test.each([
  ["native:member", "/native", "mutiny auth login --native --member", "mutiny auth logout --native"],
  ["cli:read", "", "mutiny auth login", "mutiny auth logout"],
])("login recovery stays on the selected account (%s)", async (scope, suffix, login, logout) => {
  const { credential } = await import("../src/login");
  jest.replaceProperty(process, "env", {});
  const origin = "https://example.test";
  const saved = JSON.stringify({ access: "fixture", expires: 0, scope });
  const keychain = jest.fn(async (_account: string, _operation: string): Promise<string | null> => saved);
  keychain.mockResolvedValueOnce(null);
  const run = (action: string) => credential(origin, action, scope, jest.fn(), keychain);
  const recovery = `Run ${logout}, then ${login}.`;
  for (const [action, hint] of [["status", login + " first"], ["login", logout + " to replace"], ["status", recovery]] as const) {
    const result = await run(action);
    expect(result).toMatchObject({ message: expect.stringContaining(hint) });
    expect(result).toMatchObject({ message: expect.stringContaining("--server") });
  }
  expect(keychain.mock.calls).toEqual(Array(3).fill([origin + suffix, "get"]));
});

test.each(["{broken", '{"unexpected":"field"}'])("an unreadable login can still be removed locally (%s)", async value => {
  const { credential } = await import("../src/login");
  jest.replaceProperty(process, "env", {});
  const keychain = jest.fn(async (_account: string, operation: string) => operation === "get" ? value : null);
  const run = (action: string) => credential("https://example.test", action, "cli:read", jest.fn(), keychain);
  expect(await run("status")).toMatchObject({ message: expect.stringContaining("auth logout") });
  expect(await run("logout")).toMatchObject({ message: expect.stringContaining("The local login was removed") });
  expect(keychain.mock.calls.map(([, operation]) => operation)).toEqual(["get", "get", "delete"]);
});

test("remote failures identify the problem without echoing request data", async () => {
  jest.replaceProperty(process, "env", { MUTINYBIM_TOKEN: "fixture" });
  const fetch = jest.spyOn(globalThis, "fetch");
  for (const [error, message] of [
    [new DOMException("private", "TimeoutError"), "timed out"],
    [Object.assign(new Error("private"), { code: "ENOSPC" }), "ENOSPC"],
    [new SyntaxError('Unexpected token, "private" is not valid JSON'), "Could not parse the input or server response."],
    [new Error("private"), "Remote command failed"],
  ] as const) {
    fetch.mockRejectedValueOnce(error);
    const result = await mutiny("auth", "status");
    expect(result.err).toContain(message);
    expect(result.err).not.toContain("private");
  }
  fetch.mockResolvedValueOnce(Response.json({ name: "private" }));
  expect((await mutiny("auth", "status")).err).toContain("compatible");
});

test("files ifc-update blames a bad --patch, not the server, and sends only a valid one", async () => {
  const origin = "https://example.test", id = "44b588a0-d7a0-46a6-9d13-91352c84ee21";
  jest.replaceProperty(process, "env", { MUTINYBIM_SERVER: origin, MUTINYBIM_TOKEN: "fixture" });
  const sent: unknown[] = [];
  jest.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (url === origin + "/cli/account") return Response.json({ name: "Tester", scope: "cli:links:office", models: [] });
    if (url !== origin + "/api/models/office/uploads/ifc") throw new Error("Unexpected remote request");
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, referenceId: id, versionId: null });
  });
  const update = (patch: string) => mutiny("files", "ifc-update", id, "--model", "office", "--patch", patch);
  for (const patch of ["{broken", "null", '{"rotation":90}', '{"adjustment":{"x":0,"y":0,"z":0,"rotationDeg":360}}']) {
    const refused = await update(patch);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("--patch must be a JSON object");
  }
  expect(sent).toEqual([]);
  const patch = { adjustment: { x: 1, y: 2, z: 3, rotationDeg: 90 } };
  expect((await update(JSON.stringify(patch))).code).toBe(0);
  expect(sent).toEqual([{ action: "update", referenceId: id, patch }]);
});

test("a remote failure names its kind and never prints a login, address or message", async () => {
  jest.replaceProperty(process, "env", { MUTINYBIM_TOKEN: "fixture" });
  const fetch = jest.spyOn(globalThis, "fetch");
  const secret = "SECRET_LOGIN https://private.example/model";
  const failed = (cause: object) => Object.assign(new TypeError(secret), { cause: Object.assign(new Error(secret), cause) });
  const looped = new TypeError(secret);
  looped.cause = looped;
  for (const [error, words] of [
    [failed({ code: "UND_ERR_SOCKET" }), "the connection closed before the server answered (UND_ERR_SOCKET)"],
    [failed({ code: "ECONNRESET" }), "the connection closed before the server answered (ECONNRESET)"],
    [failed({ code: "ECONNREFUSED" }), "nothing answers at the server address (ECONNREFUSED)"],
    [failed({ code: "ENOTFOUND", hostname: secret }), "name could not be looked up (ENOTFOUND)"],
    [failed({ code: "UND_ERR_CONNECT_TIMEOUT" }), "could not be reached in time (UND_ERR_CONNECT_TIMEOUT)"],
    [failed({ code: "CERT_HAS_EXPIRED" }), "certificate was not accepted (CERT_HAS_EXPIRED)"],
    [failed({ code: "EHOSTUNREACH" }), "(EHOSTUNREACH)"],
    [new StreamableHTTPError(401, secret), "did not accept your login (HTTP 401)"],
    [new StreamableHTTPError(403, secret), "the server refused access (HTTP 403)"],
    [new StreamableHTTPError(404, secret), "refused the request (HTTP 404)"],
    [new StreamableHTTPError(500, secret), "the server had an error (HTTP 500)"],
    [new StreamableHTTPError(503, secret), "busy or restarting (HTTP 503)"],
    [new McpError(ErrorCode.ConnectionClosed, secret, secret), "closed before the server answered (tool error -32000)"],
    [new McpError(ErrorCode.RequestTimeout, secret), "took too long to answer (tool error -32001)"],
    [new McpError(ErrorCode.InvalidParams, secret), "refused the request (tool error -32602)"],
    [new AgentSessionError("denied", secret), "refused access (model connection denied)"],
    [Object.assign(new Error(secret), { code: "ERR_MODULE_NOT_FOUND" }), "could not load its own code (ERR_MODULE_NOT_FOUND)"],
    [new SyntaxError(`The requested module '${secret}' does not provide an export named '${secret}'`), "could not load its own code (missing export)"],
    // Facts it doesn't know are left out, even where a login or an address could be.
    [failed({ code: "SECRET_LOGIN" }), "Remote command failed (TypeError)."],
    [failed({ code: "toString", status: secret }), "Remote command failed (TypeError)."],
    [Object.assign(new Error(secret), { name: secret, code: secret }), "Remote command failed. Check the server"],
    [looped, "Remote command failed (TypeError)."],
    [secret, "Remote command failed. Check the server"],
  ] as const) {
    fetch.mockRejectedValueOnce(error);
    const { code, out, err } = await mutiny("auth", "status");
    expect({ code, out }).toEqual({ code: 1, out: "" });
    expect(err).toContain(words);
    expect(err).toMatch(/^Remote command failed[^\n]*$/);
    expect(err).not.toMatch(/SECRET|private|https?:/);
  }
});

test("a remote command never reuses the connection that waited while it loaded the model code", async () => {
  const seen: { path: string; from: number | undefined; connection: string | undefined }[] = [];
  const server = createServer((req, res) => {
    const reply = (body?: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json" }).end(body === undefined ? "" : JSON.stringify(body));
    seen.push({ path: req.url ?? "", from: req.socket.remotePort, connection: req.headers.connection });
    if (req.url === "/oauth/token") return reply({ access_token: "fixture", refresh_token: "fixture", expires_in: 3600, scope: "cli:read" });
    if (req.url === "/cli/account") return reply({ name: "Tester", scope: "cli:read", project_id: "hosted", models: [] });
    if (req.method !== "POST") return reply(undefined, 405);
    let text = "";
    req.on("data", (part: Buffer) => { text += part.toString(); }).on("end", () => {
      const { id, method, params } = JSON.parse(text) as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (id === undefined) return reply(undefined, 202);
      reply({ jsonrpc: "2.0", id, result: method === "initialize"
        ? { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
        : { content: [{ type: "text", text: '{"revision":7}' }] } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const { credential } = await import("../src/login");
    jest.replaceProperty(process, "env", {});
    const expired = JSON.stringify({ access: "old", refresh: "old", client: "mutiny-cli", expires: 0, scope: "cli:read" });
    expect(await credential(origin, "info", "cli:read", jest.fn(), async (_account, operation) => operation === "get" ? expired : null)).toBe("fixture");
    jest.replaceProperty(process, "env", { MUTINYBIM_SERVER: origin, MUTINYBIM_TOKEN: "fixture" });
    const result = await mutiny("info", "--model", "office");
    expect(result.err).toBe("");
    expect(json(result)).toEqual({ revision: 7 });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  const before = seen.filter(({ path }) => path !== "/mcp");
  const after = seen.filter(({ path }) => path === "/mcp");
  expect(before.map(({ path, connection }) => [path, connection])).toEqual([["/oauth/token", "close"], ["/cli/account", "close"]]);
  expect(after.length).toBeGreaterThanOrEqual(3);
  for (const { from } of before) expect(after.map((request) => request.from)).not.toContain(from);
});

test("remote commands refuse ambiguous edits and credentials for another server", async () => {
  const env = process.env;
  process.env = { ...env, MUTINYBIM_SERVER: "https://example.test", MUTINYBIM_TOKEN: "fixture" };
  try {
    expect((await mutiny("run", "edit.ts", "--server", "https://example.test", "--model", "abc", "--apply")).err).toContain("--branch");
    expect((await mutiny("info", "--model", "https://other.test/m/abc")).err).toContain("selected server");
    expect((await mutiny("auth", "status", "--server", "https://other.test")).err).toContain("different server");
    expect((await mutiny("auth", "status", "--server", "http://example.test")).err).toContain("HTTPS");
  } finally {
    process.env = env;
  }
});
