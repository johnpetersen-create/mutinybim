/**
 * @jest-environment node
 *
 * `mutiny export ifc --base`: the command on real files in a temp folder, and on a model a server hands out. What the
 * export itself does is tested in `packages/bim-ifc/__tests__/base-export.test.ts`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { exportIfc, importIfc } from "@permitzip/bim-ifc";
import { executeCommand, landImport, withUpgradePolicy, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { IfcText, hostModel } from "../../bim-ifc/__tests__/i9-fixtures";
import { LINK, scene } from "../../bim-ifc/__tests__/base-fixtures";
import { importInto } from "../../bim-ifc/__tests__/record-fixtures";
import { runMutiny } from "../src/cli";
import { modelFileText, parseModelFile } from "../src/model-file";

let dir: string;
const at = (name: string) => path.join(dir, name);
const bytes = (name: string) => readFileSync(at(name));

async function mutiny(...argv: string[]): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await runMutiny(argv, {
    repoRoot: path.resolve(__dirname, "../../.."),
    readFile: async (f) => new Uint8Array(await readFile(f)),
    // These three do what `bin/mutiny.mjs` does, errors included.
    readFileIfExists: (f) => readFile(f).then((b) => new Uint8Array(b), (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "EISDIR") return null;
      throw err;
    }),
    sameFile: async (a, b) => {
      const input = await stat(a);
      return stat(b).then((output) => input.dev === output.dev && input.ino === output.ino, (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") return false;
        throw err;
      });
    },
    writeFile: async (f, b) => {
      const folder = path.dirname(path.resolve(f));
      await mkdir(folder, { recursive: true });
      const temp = path.join(folder, ".test.tmp");
      try {
        await writeFile(temp, b, { flag: "wx" });
        await rename(temp, f);
      } finally {
        await rm(temp, { force: true });
      }
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    now: () => "2026-12-01T00:00:00Z",
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function file(): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const wall = t.wall("Level 1", "Wall A", [0, 0], 6000, 200, 3000);
  t.pset("Pset_WallCommon", [wall], { FireRating: "1 HR" });
  t.product("Level 1", "IFCFURNISHINGELEMENT", "Table", [4000, 2000, 0], t.body([t.extrude(t.rect(1800, 900), 750)]));
  t.product("Level 1", "IFCCURTAINWALL", "Storefront", [0, 5000, 0], null, ".NOTDEFINED.");
  return t.text();
}

function imported(text: string, placement?: { dx: number; dy: number; dz: number; rotationDeg: number }): ModelState {
  return withUpgradePolicy(() => true, () => {
    const host = hostModel();
    return landImport(host, importIfc(text, { model: host, referenceId: "ref", sourceKey: "v1", sourceId: "ver-1", label: "Sample", disciplines: [], ...(placement ? { placement } : {}) }).records).model;
  });
}

function edited(m: ModelState, change: (table: BimElement) => object): ModelState {
  const table = Object.values(m.elements).find((e) => e.kind === "component")!;
  return { ...m, elements: { ...m.elements, [table.id]: { ...table, ...change(table) } as BimElement } };
}

function moved(m: ModelState): ModelState {
  const table = Object.values(m.elements).find((e) => e.kind === "component")!;
  const r = executeCommand(m, { type: "move_elements", ids: [table.id], delta: { x: 300, y: 200 } });
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const save = (name: string, m: ModelState) => writeFileSync(at(name), modelFileText(m));

beforeAll(() => installFirstPartyAddOns());
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mutiny-base-"));
  writeFileSync(at("original.ifc"), file());
  save("same.model.json", imported(file()));
  save("moved.model.json", moved(imported(file())));
});
afterEach(() => {
  jest.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const run = (model: string, ...more: string[]) => mutiny("export", "ifc", at(model), "--base", at("original.ifc"), "--out", at("new.ifc"), ...more);

it("with no edit, writes the original byte for byte and says what it took from it", async () => {
  const r = await run("same.model.json");
  expect(r).toMatchObject({ code: 0, err: "" });
  expect(bytes("new.ifc")).toEqual(bytes("original.ifc"));
  expect(r.out).toContain("byte for byte");
  expect(r.out).toContain(`sha384:${createHash("sha384").update(bytes("original.ifc")).digest("hex")}`);
  expect(r.out).toMatch(/1 linked objects? .*taken from the original as/);
  expect(r.out).toContain("project's settings");
});

it("with a moved table, changes one line; --json gives the same facts", async () => {
  const r = await run("moved.model.json", "--json");
  expect(r).toMatchObject({ code: 0, err: "" });
  const [before, after] = [bytes("original.ifc"), bytes("new.ifc")].map((b) => b.toString("latin1").split("\n")) as [string[], string[]];
  expect(after.filter((l, i) => l !== before[i])).toEqual([expect.stringContaining("IFCCARTESIANPOINT((4300.,2200.,0.))")]);
  const digest: unknown = expect.stringMatching(/^sha384:[0-9a-f]{96}$/);
  expect(JSON.parse(r.out)).toMatchObject({ status: "written", base: { digest }, report: { moved: [{ entity: "IfcFurnishingElement", name: "Table" }], changedRecords: 1, addedRecords: 0, linked: 1 } });
});

it("a change it can't write: names the object, exits 1 and leaves the output file as it was", async () => {
  save("bad.model.json", edited(imported(file()), () => ({ height: 900 })));
  expect((await run("bad.model.json")).code).toBe(1);
  expect(existsSync(at("new.ifc"))).toBe(false);
  writeFileSync(at("new.ifc"), "keep");
  const r = await run("bad.model.json");
  expect(r.code).toBe(1);
  expect(r.err).toMatch(/IfcFurnishingElement "Table" \(\w+\): changed: height/);
  expect(bytes("new.ifc").toString()).toBe("keep");
});

it("a recess added to an imported wall: names the wall and writes nothing, and once it is removed gives the original back", async () => {
  const set = (m: ModelState, cut: object | null): ModelState => {
    const wall = Object.values(m.elements).find((e) => e.kind === "wall")!;
    const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "set_wall_cut", wallId: wall.id, cutId: "r", cut } as Command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  };
  const recessed = set(imported(file()), { kind: "recess", face: "left", fromMm: 1000, toMm: 1800, bottomMm: 500, topMm: 1500, depthMm: 100 });
  save("recessed.model.json", recessed);
  const r = await run("recessed.model.json");
  expect(r.code).toBe(1);
  expect(r.err).toMatch(/IfcWall\w* "Wall A" \([^)]+\): changed: cuts/);
  expect(existsSync(at("new.ifc"))).toBe(false);
  save("removed.model.json", set(recessed, null));
  expect(await run("removed.model.json")).toMatchObject({ code: 0, err: "" });
  expect(bytes("new.ifc")).toEqual(bytes("original.ifc"));
});

it("a link that was moved: --base-placement in metres, as the app keeps it", async () => {
  save("same.model.json", imported(file(), { dx: 12_345.6, dy: -7012.3, dz: 0, rotationDeg: 30 }));
  const r = await run("same.model.json");
  expect(r.code).toBe(1);
  expect(r.err).toContain("--base-placement 12.3456,-7.0123,0,30");
  const placed = await run("same.model.json", "--base-placement", "12.3456,-7.0123,0,30");
  expect(placed.code).toBe(0);
  expect(placed.out).toContain("link placed at 12.3456,-7.0123,0,30 (--base-placement");
  expect(bytes("new.ifc")).toEqual(bytes("original.ifc"));
});

it("never writes over the original or the model, by any name", async () => {
  symlinkSync(at("original.ifc"), at("alias.ifc"));
  for (const target of ["original.ifc", "alias.ifc", "moved.model.json"]) {
    const before = bytes(target);
    const r = await mutiny("export", "ifc", at("moved.model.json"), "--base", at("original.ifc"), "--out", at(target));
    expect(r.code).toBe(1);
    expect(r.err).toContain("would replace");
    expect(bytes(target)).toEqual(before);
  }
});

it("a folder as the output or the original: says so", async () => {
  mkdirSync(at("folder"));
  for (const [model, base, target, folder] of [
    [at("same.model.json"), at("original.ifc"), at("folder"), at("folder")],
    [at("same.model.json"), at("original.ifc"), at("nothere/"), at("nothere/")],
    [at("same.model.json"), at("original.ifc"), ".", "."],
    [at("same.model.json"), at("original.ifc"), "..", ".."],
    [at("same.model.json"), at("folder"), at("new.ifc"), at("folder")],
    [at("folder"), at("original.ifc"), at("new.ifc"), at("folder")],
  ] as const) {
    const r = await mutiny("export", "ifc", model, "--base", base, "--out", target);
    expect(r.code).toBe(1);
    expect(r.err).toBe(`${folder} is a folder. Give the name of a file.`);
  }
});

it("a model that isn't there, and a file where the output's folder should be: one plain line", async () => {
  const missing = await run("nope.model.json");
  expect(missing.code).toBe(1);
  expect(missing.err).toMatch(/^There is no file .*nope\.model\.json[^\n]*$/);
  const inFile = await mutiny("export", "ifc", at("same.model.json"), "--base", at("original.ifc"), "--out", at("original.ifc/new.ifc"));
  expect(inFile.code).toBe(1);
  expect(inFile.err).toBe(`${at("original.ifc/new.ifc")} can't be used (ENOTDIR).`);
});

it.each([
  [["--schema", "IFC4"], /original file decides its schema/],
  [["--name", "X", "--time", "2026-01-01T00:00:00Z"], /decides its name and time/],
  [["--base-placement", "1,2,3"], /four numbers/],
  [["--base-placement", "1,2,,3"], /four numbers/],
  [["--keep-original=yes"], /keep-original/],
  [["--dpi", "3"], /Unsupported export option/],
])("%j is a mistake in the command", async (more, said) => {
  const r = await run("same.model.json", ...more);
  expect(r.code).toBe(2);
  expect(r.err).toMatch(said);
  expect(existsSync(at("new.ifc"))).toBe(false);
});

it("--keep-original: a property set that differs stops without it, and is kept as the file has it and named with it", async () => {
  const m = imported(file());
  const other = { id: "imp.v1.mine.ifc_set", kind: "ifc_set", version: 0, authoredRev: {}, set: { name: "Mine", kind: "property", properties: [] } } as unknown as BimElement;
  save("differs.model.json", { ...m, elements: { ...m.elements, [other.id]: other } });
  const without = await run("differs.model.json");
  expect(without.code).toBe(1);
  expect(without.err).toMatch(/add --keep-original\. No file was written\.\n {2}property set "Mine"/);
  expect(existsSync(at("new.ifc"))).toBe(false);
  const kept = await run("differs.model.json", "--keep-original");
  expect(kept).toMatchObject({ code: 0, err: "" });
  expect(bytes("new.ifc")).toEqual(bytes("original.ifc"));
  expect(kept.out).toMatch(/any edit to it isn't in the file: property set "Mine"/);
  // It lets no edit to an object through.
  save("bad.model.json", edited(m, () => ({ height: 900 })));
  expect((await run("bad.model.json", "--keep-original")).err).toMatch(/"Table" \(\w+\): changed: height/);
  expect((await mutiny("export", "ifc", at("same.model.json"), "--out", at("new.ifc"), "--keep-original")).code).toBe(2);
});

it("--base-placement without --base, and an original that isn't there", async () => {
  expect((await mutiny("export", "ifc", at("same.model.json"), "--out", at("new.ifc"), "--base-placement", "0,0,0,0")).code).toBe(2);
  const r = await mutiny("export", "ifc", at("same.model.json"), "--out", at("new.ifc"), "--base", at("nope.ifc"));
  expect(r.code).toBe(1);
  expect(r.err).toBe(`There is no file at ${at("nope.ifc")}.`);
});

describe("a model whose import left its record", () => {
  const text = scene();
  beforeEach(() => {
    writeFileSync(at("original.ifc"), text);
    save("same.model.json", importInto(hostModel(), text, "v1", LINK).model);
  });

  it("needs no --base-placement, and says this is the file that was imported", async () => {
    const r = await run("same.model.json");
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(bytes("new.ifc")).toEqual(bytes("original.ifc"));
    expect(r.out).toContain("(the file that was imported)");
    expect(r.out).toContain("so an object that was converted then and deleted since can't be seen.");
    expect(r.out).toContain("The link sat at 12.3456,-7.0123,0,30");
  });

  it("another file: exits 1 with both digests, with --keep-original too, and writes nothing", async () => {
    writeFileSync(at("original.ifc"), `${text}\n`);
    for (const more of [[], ["--keep-original"]]) {
      const r = await run("same.model.json", ...more);
      expect(r.code).toBe(1);
      for (const read of [text, `${text}\n`]) expect(r.err).toContain(createHash("sha384").update(read).digest("hex"));
      expect(existsSync(at("new.ifc"))).toBe(false);
    }
  });
});

it("works on a model a server hands out", async () => {
  const origin = "https://example.test";
  jest.replaceProperty(process, "env", { MUTINYBIM_SERVER: origin, MUTINYBIM_TOKEN: "fixture" } as unknown as NodeJS.ProcessEnv);
  jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (url === `${origin}/cli/account`) return Response.json({ name: "Tester", scope: "cli:read", models: [] });
    if (url === `${origin}/cli/snapshot?model=i9-host`) return new Response(readFileSync(at("moved.model.json"), "utf8"));
    throw new Error("Unexpected remote request");
  });
  const r = await mutiny("export", "ifc", "--model", "i9-host", "--base", at("original.ifc"), "--out", at("new.ifc"));
  expect(r).toMatchObject({ code: 0, err: "" });
  expect(bytes("new.ifc").toString("latin1")).toContain("(4300.,2200.,0.)");
});

it("without --base, the export is what it was", async () => {
  expect((await mutiny("export", "ifc", at("moved.model.json"), "--out", at("plain.ifc"))).code).toBe(0);
  const model = parseModelFile(readFileSync(at("moved.model.json"), "utf8"), "moved.model.json");
  const plain = exportIfc({ model, project: { id: model.modelId, name: model.modelId }, timeStamp: "2026-12-01T00:00:00Z", fileName: "plain.ifc" });
  expect(Buffer.compare(bytes("plain.ifc"), Buffer.from(plain.bytes))).toBe(0);
});
