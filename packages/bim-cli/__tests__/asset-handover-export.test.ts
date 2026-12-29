/**
 * @jest-environment node
 *
 * #2263: `mutiny export asset-register` writes the asset register of one
 * saved model as an .xlsx handover workbook, one worksheet per sheet that
 * `schedule.assetHandover` reads, and never replaces a file.
 */
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { DEFAULT_SETTINGS, asRevision, csvListItems, withAssetCare, type BimElement, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";
import { assetHandoverXlsx } from "../src/asset-handover-export";
import { modelFileText } from "../src/model-file";

const repoRoot = path.resolve(__dirname, "../../..");
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const PUMP: PartTypeDefinition = withAssetCare({
  familyName: "Pump", typeName: "Inline", category: "mechanical_equipment",
  typeParams: [{ name: "manufacturer", label: "Manufacturer", kind: "text" }], typeValues: { manufacturer: "Example Pumps" }, instanceParams: [],
  connectors: [], geometry: [{ kind: "box", center: [0, 0, 150], size: [400, 300, 300] }], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
}, { warrantyStart: "2027-07-15", warrantyYears: 2, maintenance: [{ task: "Check seal", intervalMonths: 6 }] });

const model: ModelState = {
  modelId: "asset-handover-cli", revision: asRevision(4), connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t.pump", kind: "part_type", definition: PUMP }),
    el({ id: "p-1", kind: "part", typeId: "t.pump", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {} }),
  ].map((e) => [e.id, e])),
};

async function cli(argv: readonly string[], existing: readonly string[] = [], input: ModelState = model) {
  const files = new Map<string, Uint8Array>([["model.json", new TextEncoder().encode(modelFileText(input))]]);
  for (const name of existing) files.set(name, new Uint8Array([1]));
  const output: string[] = [];
  const errors: string[] = [];
  const io: MutinyIo = {
    repoRoot,
    readFile: async (name) => { const f = files.get(name); if (!f) throw new Error(`Fixture not found: ${name}`); return f; },
    readFileIfExists: async (name) => files.get(name) ?? null,
    writeFile: async () => { throw new Error("The asset register export must not replace files."); },
    writeNewFile: async (name, bytes) => { if (files.has(name)) return false; files.set(name, bytes); return true; },
    stdout: (line) => output.push(line), stderr: (line) => errors.push(line),
  };
  const code = await runMutiny([...argv], io);
  return { code, files, output, errors };
}

const sheetXml = (book: Record<string, Uint8Array>, n: number) => strFromU8(book[`xl/worksheets/sheet${n}.xml`] ?? new Uint8Array());

test("writes one worksheet per handover sheet, MISSING where the model holds no value", async () => {
  const { code, files, output } = await cli(["export", "asset-register", "model.json", "--out", "handover.xlsx"]);
  expect(code).toBe(0);
  expect(output.join("\n")).toMatch(/^Wrote handover\.xlsx: 1 asset of 1 type, 0 systems, 1 maintenance task, \d+ gaps, from revision 4\./);
  const book = unzipSync(files.get("handover.xlsx")!);
  const names = [...strFromU8(book["xl/workbook.xml"]!).matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  expect(names).toEqual(["Contents", "Type", "Component", "System", "Job", "Gaps"]);
  const component = sheetXml(book, 3);
  expect(component).toContain(">P-1<");
  expect(component).toContain(">2029-07-15<");
  expect(component).toContain(">MISSING<");
  // Numbers stay numbers: the job's frequency in months.
  expect(sheetXml(book, 5)).toContain("<v>6</v>");
});

test("filters like the register, and never replaces a file", async () => {
  const none = await cli(["export", "asset-register", "model.json", "--out", "none.xlsx", "--categories", "electrical_equipment", "--json"]);
  expect(none.code).toBe(0);
  expect(JSON.parse(none.output.join("\n"))).toMatchObject({ status: "written", counts: { Type: 0, Component: 0, Gaps: 0 }, profile: "cobie-2.4-shaped" });

  const taken = await cli(["export", "asset-register", "model.json", "--out", "handover.xlsx"], ["handover.xlsx"]);
  expect(taken.code).not.toBe(0);
  expect(taken.errors.join("\n")).toMatch(/already there/);

  const wrong = await cli(["export", "asset-register", "model.json", "--out", "handover.csv"]);
  expect(wrong.code).not.toBe(0);
  expect(wrong.errors.join("\n")).toMatch(/--out <new\.xlsx>/);

  const badCategory = await cli(["export", "asset-register", "model.json", "--out", "x.xlsx", "--categories", "boilers"]);
  expect(badCategory.code).not.toBe(0);
  expect(badCategory.errors.join("\n")).toMatch(/isn't a part category/);
});

function withMembers(marks: string[]): ModelState {
  const elements = {
    ...model.elements,
    system: el({ id: "system", kind: "mep_system", name: "Supply", domain: "pipe", systemKind: "chilled_water_supply" }),
    run: el({ id: "run", kind: "run_segment", systemId: "system", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    ...Object.fromEntries(marks.map((mark, i) => {
      const id = `p-${i + 1}`;
      return [id, el({ ...model.elements["p-1"], id, mark, links: { inlet: { elementId: "run", port: i ? "end" : "start" } } })];
    })),
  };
  return { ...model, elements };
}

test("workbook readback distinguishes a single comma in a mark from a list of two members", () => {
  const read = (marks: string[]) => {
    const book = unzipSync(assetHandoverXlsx(withMembers(marks), {}).bytes);
    const xml = sheetXml(book, 4);
    expect(xml).not.toContain("<f>");
    const value = /<c r="C2" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t>/.exec(xml)?.[1] ?? "";
    const decoded = value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
    return csvListItems(decoded, ",");
  };
  expect(read(["Pump, A"])).toEqual(["Pump, A"]);
  expect(read(["A, Pump"])).toEqual(["A, Pump"]);
  expect(read(["Pump", "A"])).toEqual(["A", "Pump"]);
  expect(read(['=test("A, B") & <C>'])).toEqual(['=test("A, B") & <C>']);
});

test("the CLI counts a system once when its membership spans multiple worksheet rows", async () => {
  const many = withMembers(Array.from({ length: 600 }, (_, i) => `Pump, ${i} ${"A".repeat(50)}`));
  const { code, output, files } = await cli(["export", "asset-register", "model.json", "--out", "many.xlsx"], [], many);
  expect(code).toBe(0);
  expect(output.join(" ")).toContain("600 assets of 1 type, 1 system,");
  const rows = sheetXml(unzipSync(files.get("many.xlsx")!), 4).match(/<row /g);
  expect(rows?.length).toBeGreaterThan(2); // Header plus at least two rows of members.
});
