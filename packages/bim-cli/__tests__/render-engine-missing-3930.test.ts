/**
 * @jest-environment node
 *
 * #3930: when the solid geometry engine cannot load during `mutiny render sheet`,
 * the CLI must not silently print modeled parts as boxes — it reports the
 * solid-engine warning on stderr and in JSON output.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withUpgradePolicy, type Command } from "@permitzip/bim-kernel";
import { parts, units } from "@permitzip/bim-script";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

jest.mock("@permitzip/bim-editor/contracts/bim/part-geometry", () => ({
  hasModeledParts: () => true,
  initPartGeometry: () => Promise.reject(new Error("no WebAssembly here")),
}));

const ROOT = path.resolve(__dirname, "../../..");
beforeAll(() => installFirstPartyAddOns());

function slopedPartSheetModel() {
  return withUpgradePolicy(() => true, () => {
    const b = new Building();
    const { in: inch } = units;
    const strip = (s: number) => parts.polygon([[inch(0), inch(40)], [inch(60 * s), inch(15)], [inch(60 * s), inch(17)], [inch(0), inch(42)]]);
    const two = parts.part("Two strips", { type: "2", category: "generic" });
    for (const s of [-1, 1]) two.extrude(strip(s), { on: "side", from: inch(-1), to: inch(1) });
    b.ok({ type: "save_part_types", label: "Save", types: [{ typeId: "t.two", definition: two.build() }] } as unknown as Command);
    b.ok({ type: "place_part", partId: "p-two", typeId: "t.two", levelId: "lvl-1", mark: "TWO", position: { x: 0, y: 0 }, offsetMm: 0 } as unknown as Command);
    b.ok({
      type: "create_view",
      viewId: "v-front",
      name: "Front",
      viewType: "elevation",
      props: { scale: 24, section: { start: { x: -2000, y: -1500 }, end: { x: 2000, y: -1500 }, direction: 1, depthMm: 6000 } },
    });
    b.ok({ type: "create_sheet", sheetId: "s-t1", number: "T-1", name: "TEST" });
    b.ok({ type: "place_viewport", viewportId: "vp-1", sheetId: "s-t1", viewId: "v-front", center: { x: 300, y: 200 }, scale: 24 });
    return b.head;
  });
}

it("mutiny render sheet warns on stderr and in JSON when the solid engine fails to load (#3930)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "render-engine-missing-3930-"));
  try {
    const modelFile = path.join(dir, "r.model.json");
    const svgFile = path.join(dir, "r.svg");
    writeFileSync(modelFile, modelFileText(slopedPartSheetModel()));

    const out: string[] = [];
    const err: string[] = [];
    const read = async (name: string) => new Uint8Array(await readFile(name));
    const readIf = async (name: string) => {
      try { return new Uint8Array(await readFile(name)); } catch { return null; }
    };
    const write = async (name: string, bytes: Uint8Array) => { writeFileSync(name, bytes); };
    const code = await runMutiny(["render", "sheet", "T-1", "--model", modelFile, "--out", svgFile, "--json"], {
      repoRoot: ROOT, readFile: read, readFileIfExists: readIf, writeFile: write,
      stdout: (t) => out.push(t), stderr: (t) => err.push(t),
    });

    expect(code).toBe(0);
    expect(err.join("\n")).toMatch(/solid geometry engine didn't load.*no WebAssembly here.*simplified bounding geometry/);
    const json = JSON.parse(out.join("\n")) as { readonly status: string; readonly warnings?: readonly string[] };
    expect(json.status).toBe("written");
    expect(json.warnings).toEqual([expect.stringMatching(/solid geometry engine didn't load.*no WebAssembly here/)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
