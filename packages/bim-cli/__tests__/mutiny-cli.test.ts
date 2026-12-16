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
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { danglingReferences, entityCounts, readStep } from "@permitzip/bim-ifc";
import { asRevision, executeCommand, type Command, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { CORE_TOOL_BUDGET } from "@permitzip/bim-mcp";
import { starterModel } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLES } from "@permitzip/bim-script";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelIdForPath, parseModelFile } from "../src/model-file";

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
    // A routed duct with one segment tilted 5 mm, as an older model or an import leaves it (the dev server's open-issue model).
    installFirstPartyAddOns();
    let m = starterModel("tilted");
    const route: Command = { type: "route_run", idPrefix: "bad", levelId: "level-1", domain: "duct", size: { shape: "rect", width: 304.8, height: 203.2 }, elevationMm: 2743.2, system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" }, points: [{ x: 0, y: 0 }, { x: 6096, y: 0 }] };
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
});

describe("mutiny export ifc and render sheet", () => {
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

  it("renders a sheet, by number or id, to SVG, PNG and PDF", async () => {
    expect((await mutiny("render", "sheet", "A-101", "--model", at("office.model.json"), "--out", at("a101.svg"))).code).toBe(0);
    expect(readFileSync(at("a101.svg"), "utf8")).toMatch(/^<svg[\s\S]*A-101[\s\S]*<\/svg>\s*$/);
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
  it("serves one model and retries its file write before acknowledging a save", async () => {
    await mutiny("new", at("served.model.json"));
    const before = readFileSync(at("served.model.json"), "utf8");
    let stop: () => void = () => {};
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const err: string[] = [];
    let writes = 0;
    const serving = runMutiny(["mcp", at("served.model.json"), "--http", "--port", "0", "--approve", "auto"], io({
      untilStopped: () => stopped,
      async writeFile(file, bytes) {
        if (file === at("served.model.json") && ++writes === 1) throw new Error("file temporarily unavailable");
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
      expect(readFileSync(at("served.model.json"), "utf8")).toBe(before);
      const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? "{}") as Record<string, unknown>;
      const preview = await call("bim_run_script", { model_id: "served", script: { source: ONE_WALL, reads: { levels: true } } });
      expect(preview.status).toBe("previewed");
      expect(readFileSync(at("served.model.json"), "utf8")).toBe(before);
      const applied = await call("bim_apply_output", (preview.apply_with as { args: Record<string, unknown> }).args);
      expect(applied.status).toBe("saved");
      expect(writes).toBe(2);
    } finally {
      await client.close();
      stop();
    }
    expect(await serving).toBe(0);
    const saved = modelAt(at("served.model.json"));
    expect(saved.revision).toBe(1);
    expect(kinds(saved)).toContain("wall");
    expect(readFileSync(at("served.model.json.bak"), "utf8")).toBe(before);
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
