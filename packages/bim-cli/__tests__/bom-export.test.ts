/**
 * @jest-environment node
 *
 * #2285 Later Step 2: `mutiny export bom` writes the same deterministic 3-sheet
 * `.xlsx` workbook as `exportTo("bom-xlsx", ...)` and never replaces a file.
 */
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { DEFAULT_SETTINGS, asRevision, withLeadTime, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

const repoRoot = path.resolve(__dirname, "../../..");
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;

const SWITCHBOARD: PartTypeDefinition = withLeadTime({
  familyName: "Switchboard",
  typeName: "4000 A",
  category: "electrical_equipment",
  typeParams: [{ name: "manufacturer", label: "Manufacturer", kind: "text" }],
  typeValues: { manufacturer: "Example Electric" },
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1800] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
}, { weeks: 40, source: "Quote Q-CLI-1", basis: "selected" });

const model: ModelState = {
  modelId: "bom-cli",
  revision: asRevision(3),
  connections: [],
  settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "st1", kind: "construction_stage", stage: { name: "Early power", order: 1, plannedStart: "2027-01-04" } }),
    el({ id: "t.sb", kind: "part_type", definition: SWITCHBOARD }),
    el({ id: "sb-1", kind: "part", typeId: "t.sb", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "SB-1", values: {}, constructionStageId: "st1" }),
  ].map((e) => [e.id, e])),
};

async function cli(argv: readonly string[], existing: readonly string[] = []) {
  const files = new Map<string, Uint8Array>([["model.json", new TextEncoder().encode(modelFileText(model))]]);
  for (const name of existing) files.set(name, new Uint8Array([1]));
  const output: string[] = [];
  const errors: string[] = [];
  const io: MutinyIo = {
    repoRoot,
    readFile: async (name) => { const f = files.get(name); if (!f) throw new Error(`Fixture not found: ${name}`); return f; },
    readFileIfExists: async (name) => files.get(name) ?? null,
    writeFile: async () => { throw new Error("The BOM export must not replace files."); },
    writeNewFile: async (name, bytes) => { if (files.has(name)) return false; files.set(name, bytes); return true; },
    stdout: (line) => output.push(line),
    stderr: (line) => errors.push(line),
  };
  const code = await runMutiny([...argv], io);
  return { code, files, output, errors };
}

test("mutiny export bom writes the exact same bytes as exportTo(\"bom-xlsx\")", async () => {
  const { code, files, output } = await cli([
    "export", "bom", "model.json", "--out", "bom.xlsx", "--long-lead-over", "12", "--on", "2026-06-01", "--json",
  ]);
  expect(code).toBe(0);
  const parsed = JSON.parse(output.join("\n"));
  expect(parsed).toMatchObject({ status: "written", file: "bom.xlsx", revision: 3, counts: { sheets: 3, product_lines: 1, long_lead: 1, late: 1 } });

  const expected = exportTo("bom-xlsx", {
    model,
    project: { id: "bom-cli", name: "bom-cli" },
    timeStamp: "1970-01-01T00:00:00.000Z",
    scope: { kind: "model" },
    fileName: "bom.xlsx",
    options: { longLeadOverWeeks: 12, statusDate: "2026-06-01" },
  });
  expect(Buffer.from(files.get("bom.xlsx")!).equals(Buffer.from(expected.bytes))).toBe(true);

  const book = unzipSync(files.get("bom.xlsx")!);
  const names = [...strFromU8(book["xl/workbook.xml"]!).matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  expect(names).toEqual(["Summary", "Bill of Materials", "Long-Lead Timeline"]);
});

test("mutiny export bom refuses existing files, non-xlsx targets, and invalid options", async () => {
  const taken = await cli(["export", "bom", "model.json", "--out", "bom.xlsx"], ["bom.xlsx"]);
  expect(taken.code).not.toBe(0);
  expect(taken.errors.join("\n")).toMatch(/already there/);

  const wrongExt = await cli(["export", "bom", "model.json", "--out", "bom.csv"]);
  expect(wrongExt.code).not.toBe(0);
  expect(wrongExt.errors.join("\n")).toMatch(/--out <new\.xlsx>/);

  const badDate = await cli(["export", "bom", "model.json", "--out", "bom.xlsx", "--on", "not-a-date"]);
  expect(badDate.code).not.toBe(0);
  expect(badDate.errors.join("\n")).toMatch(/YYYY-MM-DD/);

  const noDateForWindow = await cli(["export", "bom", "model.json", "--out", "bom.xlsx", "--at-risk-days", "7"]);
  expect(noDateForWindow.code).not.toBe(0);
  expect(noDateForWindow.errors.join("\n")).toMatch(/requires statusDate/);
});

test.each<[string, string]>([["--long-lead-over", ""], ["--at-risk-days", "   "]])(
  "Procurement: blank %s is not an explicit zero",
  async (flag, value) => {
    const base = ["export", "bom", "model.json", "--out", "test.xlsx", "--on", "2026-06-01", flag];
    const zero = await cli([...base, "0"]);
    expect(zero.code).toBe(0);
    expect(zero.files.has("test.xlsx")).toBe(true);
    const blank = await cli([...base, value]);
    expect(blank.code).not.toBe(0);
    expect(blank.errors.join("\n")).toContain(flag);
    expect(blank.files.has("test.xlsx")).toBe(false);
  },
);
