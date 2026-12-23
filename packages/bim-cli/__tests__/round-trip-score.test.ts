/**
 * @jest-environment node
 *
 * `mutiny score round-trip`: the real command on two hand-written files
 * (`packages/bim-ifc/__tests__/i9-fixtures.ts`). What is left of them is held as a ratchet: a floor may only rise,
 * in the same change that improves it.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isIfcRoundTripScore, readStep, type IfcRoundTripScore } from "@permitzip/bim-ifc";
import { architectureAndStructure, mechanicalAndSprinkler } from "../../bim-ifc/__tests__/i9-fixtures";
import { runMutiny, type MutinyIo } from "../src/cli";

let dir: string;
const at = (name: string) => path.join(dir, name);

async function mutiny(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: MutinyIo = {
    repoRoot: path.resolve(__dirname, "../../.."),
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async () => { throw new Error("a score never overwrites"); },
    writeNewFile: async (f, bytes) => {
      if (existsSync(f)) return false;
      await writeFile(f, bytes, { flag: "wx" });
      return true;
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  const code = await runMutiny(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const load = async (name: string): Promise<IfcRoundTripScore> => {
  const saved: unknown = JSON.parse(await readFile(at(name), "utf8"));
  if (!isIfcRoundTripScore(saved)) throw new Error(`${name} is not a round-trip score`);
  return saved;
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mutiny-round-trip-"));
  writeFileSync(at("arch.ifc"), architectureAndStructure().text);
  writeFileSync(at("mech.ifc"), mechanicalAndSprinkler().text);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mutiny score round-trip", () => {
  it.each([
    // The curtain wall has no shape of its own and stays linked.
    ["arch", { objects: 10, present: 9, properties: 2, storeys: 1 }],
    // The two sprinkler heads and the duct with no material stay linked.
    ["mech", { objects: 6, present: 3, properties: 0, storeys: 0 }],
  ])("holds what is left of %s at or above its floor", async (name, floor) => {
    const ran = await mutiny("score", "round-trip", at(`${name}.ifc`), "--out", at(`${name}.json`), "--export", at(`${name}-out.ifc`));
    expect(ran).toMatchObject({ code: 0, err: "" });
    const s = await load(`${name}.json`);
    expect(s.counts.objects).toBe(floor.objects);
    expect(s.counts.present).toBeGreaterThanOrEqual(floor.present);
    expect(s.counts.aspects.properties.itemsKept).toBeGreaterThanOrEqual(floor.properties);
    expect(s.counts.ids.storey.kept).toBeGreaterThanOrEqual(floor.storeys);
    expect(s.counts.bodyLost).toBe(0);
    expect(s.counts.present + s.counts.folded + s.counts.missing).toBe(s.counts.objects);
    // The exported file is the one that was scored.
    const text = await readFile(at(`${name}-out.ifc`), "utf8");
    expect(readStep(text).schemas.join()).toBe(s.exported.schema);
    for (const o of s.objects) expect(text.includes(`'${o.globalId}'`)).toBe(o.status === "present");
    expect(ran.out).toMatch(/file version +IFC4 -> IFC4X3_ADD2 \(not judged\)/);
    expect(ran.out).toMatch(/not compared: .*position, its shape and its property values were not compared/);
  });

  it("exits 0 against the same run and 1 against a better one, from --against and from compare", async () => {
    expect((await mutiny("score", "round-trip", at("arch.ifc"), "--out", at("now.json"))).code).toBe(0);
    expect(await mutiny("score", "round-trip", at("arch.ifc"), "--against", at("now.json"))).toMatchObject({ code: 0, out: expect.stringMatching(/nothing got worse/) });
    // A better earlier run: it also had the project's id.
    const now = await load("now.json");
    const better = { ...now, ids: now.ids.map((i) => (i.kind === "project" ? { ...i, kept: true } : i)), counts: { ...now.counts, ids: { ...now.counts.ids, project: { inFile: 1, kept: 1 } } } };
    writeFileSync(at("better.json"), JSON.stringify(better));
    expect(await mutiny("score", "round-trip", at("arch.ifc"), "--against", at("better.json"))).toMatchObject({ code: 1, out: expect.stringMatching(/worse: project ids kept 1 -> 0[\s\S]*IfcProject .*its id is no longer kept/) });
    expect((await mutiny("score", "compare", at("better.json"), at("now.json"))).code).toBe(1);
    expect(await mutiny("score", "compare", at("now.json"), at("better.json"))).toMatchObject({ code: 0, out: expect.stringMatching(/better: project ids kept 0 -> 1/) });
  });

  it("can't compare another file or mesh-file mode, or a score of another kind", async () => {
    for (const [name, ...args] of [["a", "arch.ifc"], ["m", "mech.ifc"], ["off", "arch.ifc", "--no-mesh-files"]] as const) {
      const [file, ...flags] = args;
      expect((await mutiny("score", "round-trip", at(file), "--out", at(`${name}.json`), ...flags)).code).toBe(0);
    }
    expect(await mutiny("score", "compare", at("a.json"), at("m.json"))).toMatchObject({ code: 1, out: expect.stringMatching(/different files/) });
    expect(await mutiny("score", "compare", at("a.json"), at("off.json"))).toMatchObject({ code: 1, out: expect.stringMatching(/mesh files/) });
    expect((await mutiny("score", "import", at("arch.ifc"), "--no-shapes", "--out", at("import.json"))).code).toBe(0);
    expect(await mutiny("score", "compare", at("a.json"), at("import.json"))).toMatchObject({ code: 2, err: expect.stringMatching(/two of the same kind/) });
    writeFileSync(at("damaged.json"), JSON.stringify({ ...(await load("a.json")), objects: [] }));
    for (const pair of [["a", "damaged"], ["damaged", "a"]] as const) {
      const ran = await mutiny("score", "compare", ...pair.map((n) => at(`${n}.json`)));
      expect(ran).toMatchObject({ code: 2, err: expect.stringMatching(/damaged\.json is not a round-trip score/) });
    }
    expect(await mutiny("score", "round-trip", at("arch.ifc"), "--against", at("import.json"))).toMatchObject({ code: 2, err: expect.stringMatching(/not a round-trip score/) });
    expect(await mutiny("score", "import", at("arch.ifc"), "--no-shapes", "--against", at("a.json"))).toMatchObject({ code: 2, err: expect.stringMatching(/not an import score/) });
  });

  it("never replaces a file, and answers a bad file in one line", async () => {
    const source = await readFile(at("mech.ifc"), "utf8");
    for (const flag of ["--out", "--export"]) expect(await mutiny("score", "round-trip", at("mech.ifc"), flag, at("mech.ifc"))).toMatchObject({ code: 2, err: expect.stringMatching(/already there/) });
    expect(await readFile(at("mech.ifc"), "utf8")).toBe(source);
    expect((await mutiny("score", "round-trip", at("mech.ifc"), "--out", at("x"), "--export", at("x"))).code).toBe(2);
    expect(existsSync(at("x"))).toBe(false);
    // One file spelled two ways is refused before anything is written.
    expect(await mutiny("score", "round-trip", at("mech.ifc"), "--out", at("x"), "--export", `${dir}/./x`)).toMatchObject({ code: 2, err: expect.stringMatching(/different filenames/) });
    expect(existsSync(at("x"))).toBe(false);
    writeFileSync(at("text.ifc"), "hello");
    writeFileSync(at("cut.ifc"), source.slice(0, source.length / 2));
    writeFileSync(at("bad.json"), "{");
    for (const args of [[at("none.ifc")], [at("text.ifc")], [at("cut.ifc")], [at("mech.ifc"), "--against", at("bad.json")]]) {
      const ran = await mutiny("score", "round-trip", ...args);
      expect(ran.code).toBe(2);
      expect(ran.err).not.toMatch(/\n/);
    }
    for (const args of [[], [at("arch.ifc"), at("mech.ifc")], [at("arch.ifc"), "--no-shapes"], [at("arch.ifc"), "--aginst", "x"]]) expect(await mutiny("score", "round-trip", ...args)).toMatchObject({ code: 2, err: expect.stringMatching(/usage: mutiny/) });
    expect((await mutiny("score", "import", at("arch.ifc"), "--no-mesh-files")).code).toBe(2);
  });
});
