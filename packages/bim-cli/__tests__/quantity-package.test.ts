/** @jest-environment node */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, type ModelState } from "@permitzip/bim-kernel";
import { runExample } from "@permitzip/bim-mcp/examples";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";
import { makeQuantityPackage, makeQuantityPackageSet, readQuantityPackageSelection } from "../src/quantity-package";
import { staticWorkbook } from "../src/workbook";

jest.mock("@permitzip/bim-mcp", () => ({
  ...jest.requireActual("@permitzip/bim-mcp"),
  solidEngineFor: jest.fn(jest.requireActual("@permitzip/bim-mcp").solidEngineFor),
}));

const repoRoot = path.resolve(__dirname, "../../..");
const args = [
  "export", "quantities", "model.json", "--sheet", "Q-101", "--schedule", "lower-wall-quantities",
  "--revision", "1", "--out", "handoff.zip", "--json",
];
let model: ModelState;
const options = { sheet: "Q-101", viewId: "lower-wall-quantities", revision: 1 };
const required = (files: Record<string, Uint8Array>, name: string) => {
  const found = files[name];
  if (!found) throw new Error(`Missing ${name}`);
  return found;
};
const json = (files: Record<string, Uint8Array>, name: string) => JSON.parse(strFromU8(required(files, name)));

async function cli(extra: Partial<MutinyIo> = {}, argv = args, selections?: unknown) {
  const source = new TextEncoder().encode(modelFileText(model));
  const files = new Map<string, Uint8Array>([["model.json", source]]);
  if (selections !== undefined) files.set("pairs.json", new TextEncoder().encode(JSON.stringify(selections)));
  const output: string[] = [];
  const errors: string[] = [];
  const code = await runMutiny(argv, {
    repoRoot, readFile: async (name) => {
      const file = files.get(name);
      if (!file) throw new Error(`Fixture not found: ${name}`);
      return file;
    }, readFileIfExists: async (name) => files.get(name) ?? null,
    writeFile: async () => { throw new Error("Quantity export must not replace files."); },
    writeNewFile: async (name, bytes) => {
      if (files.has(name)) return false;
      files.set(name, bytes);
      return true;
    },
    stdout: (line) => output.push(line), stderr: (line) => errors.push(line), ...extra,
  });
  return { code, files, output, errors, source };
}

beforeAll(async () => {
  installFirstPartyAddOns();
  const source = await readFile(path.join(__dirname, "fixtures/quantity-package.ts"), "utf8");
  model = (await runExample(source, { repoRoot, modelId: "wall-handoff" })).model;
}, 120_000);

test("one saved model yields a placed schedule, exact native units and evidence for each artifact", async () => {
  const result = await cli();
  expect(result.errors).toEqual([]);
  expect(result.code).toBe(0);
  expect(result.files.get("model.json")).toEqual(result.source);
  const zip = result.files.get("handoff.zip");
  if (!zip) throw new Error("No package");
  const files = unzipSync(zip);
  expect(Object.keys(files).sort()).toEqual(["drawing.pdf", "quantities.xlsx", "receipt.json", "report.json"]);
  const receipt = json(files, "receipt.json");
  const report = json(files, "report.json");
  expect(receipt.identity).toEqual(report.identity);
  expect(receipt.identity).toMatchObject({ modelId: "wall-handoff", revision: 1, snapshotSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  for (const artifact of receipt.outputs) {
    const bytes = required(files, artifact.name);
    expect(artifact.length).toBe(bytes.length);
    expect(artifact.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  }
  expect(report.scope).toMatchObject({
    sheetNumber: "Q-101", measuredElementIds: [expect.stringMatching(/^wall-/)], scheduledButUnmeasuredIds: [],
    measuredElementsOutsideSchedule: 2, referenceMeasurementsExcluded: 1,
  });
  expect(report.lines).toHaveLength(2);
  expect(report.lines[0]).toMatchObject({ measure: "qto.area_net", unit: "m2" });
  expect(report.lines[0].value).toBeCloseTo(5.432 * 3 - 0.9 * 2.1, 8);
  expect(report.lines[1]).toMatchObject({ measure: "qto.length", unit: "m", value: 5.432 });
  expect(report.printedSchedule.cells[2]).toEqual(["GRAND TOTAL", "5.432 m", "14.406 m²"]);
  const book = unzipSync(required(files, "quantities.xlsx"));
  expect(strFromU8(required(book, "xl/worksheets/sheet2.xml"))).toContain("14.406 m²");
  expect(strFromU8(required(book, "xl/worksheets/sheet3.xml"))).toContain("<v>5.432</v>");
  const pdf = await PDFDocument.load(required(files, "drawing.pdf"));
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getKeywords()).toContain(receipt.identity.snapshotSha256);
  expect((await makeQuantityPackage(model, options)).bytes).toEqual(zip);
}, 60_000);

test("imperial handoff pairs schedule headings and totals while keeping native takeoff quantities in SI", async () => {
  const imperial: ModelState = { ...model, settings: { ...model.settings, unitSystem: "imperial" } };
  const files = unzipSync((await makeQuantityPackage(imperial, options)).bytes);
  const report = json(files, "report.json");
  expect(report.printedSchedule.cells[0].slice(1)).toEqual(["CENTRELINE FT", "NET FACE FT²"]);
  expect(report.printedSchedule.cells[2]).toEqual(["GRAND TOTAL", "17.82 ft", "155.06 ft²"]);
  expect(report.lines[0]).toMatchObject({ measure: "qto.area_net", unit: "m2" });
  expect(report.lines[0].value).toBeCloseTo(14.406, 8);
  expect(report.lines[1]).toMatchObject({ measure: "qto.length", unit: "m", value: 5.432 });
  const book = unzipSync(required(files, "quantities.xlsx"));
  const printed = strFromU8(required(book, "xl/worksheets/sheet2.xml"));
  expect(printed).toContain("CENTRELINE FT");
  expect(printed).toContain("155.06 ft²");
  expect(strFromU8(required(book, "xl/worksheets/sheet3.xml"))).toContain("<v>5.432</v>");
}, 60_000);

test("does not reserve an output for an outdated snapshot, wrong sheet, or late output collision", async () => {
  for (const [argv, message] of [
    [args.map((item) => item === "1" ? "2" : item), "not requested revision 2"],
    [[...args, "--snapshot-sha256", "0".repeat(64)], "do not match the requested snapshot hash"],
    [args.map((item) => item === "lower-wall-quantities" ? "not-placed" : item), "placed exactly once"],
  ] as const) {
    const result = await cli({}, [...argv]);
    expect(result.code).toBe(1);
    expect(result.errors.join(" ")).toContain(message);
    expect(result.files.has("handoff.zip")).toBe(false);
  }
  const collision = await cli({ writeNewFile: async () => false });
  expect(collision.code).toBe(1);
  expect(collision.errors.join(" ")).toContain("already there");
});

test("the old snapshot hash refuses an amended model even at the same revision", async () => {
  const old = await makeQuantityPackage(model, options);
  const wall = Object.values(model.elements).find((element) => element.kind === "wall" && element.end.x === 5432);
  if (wall?.kind !== "wall") throw new Error("Missing measured wall");
  const revised = { ...model, elements: { ...model.elements, [wall.id]: { ...wall, end: { ...wall.end, x: 6123 } } } };
  await expect(makeQuantityPackage(revised, { ...options, snapshotSha256: old.receipt.identity.snapshotSha256 })).rejects.toThrow("snapshot hash");
  const next = await makeQuantityPackage({ ...revised, revision: asRevision(2) }, { ...options, revision: 2 });
  const nextReport = json(unzipSync(next.bytes), "report.json");
  expect(nextReport.lines[1].value).toBeCloseTo(6.123, 8);
  expect(next.receipt.identity).toMatchObject({ revision: 2 });
  expect(next.receipt.identity.snapshotSha256).not.toEqual(old.receipt.identity.snapshotSha256);
  expect(json(unzipSync(old.bytes), "report.json").lines[1].value).toBe(5.432);
});

const setArgs = ["export", "quantities", "model.json", "--selection", "pairs.json", "--revision", "1", "--out", "handoff.zip", "--json"];
const selected = [
  { sheet: "Q-101", schedule: "lower-wall-quantities" },
  { sheet: "qto-upper", schedule: "upper-wall-quantities" },
];

test("paired quantities and drawings from two explicit sheets reopen independently against one exact snapshot", async () => {
  const result = await cli({}, setArgs, selected);
  expect(result.errors).toEqual([]);
  expect(result.code).toBe(0);
  expect(result.files.get("model.json")).toEqual(result.source);
  const zip = result.files.get("handoff.zip")!;
  const files = unzipSync(zip);
  expect(Object.keys(files).sort()).toEqual([
    "receipt.json", "sheets/01/drawing.pdf", "sheets/01/quantities.xlsx", "sheets/01/report.json",
    "sheets/02/drawing.pdf", "sheets/02/quantities.xlsx", "sheets/02/report.json",
  ]);
  const receipt = json(files, "receipt.json");
  expect(receipt).toMatchObject({
    schema: "mutiny.quantity-package-set-receipt/1",
    identity: { modelId: "wall-handoff", revision: 1, snapshotSha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    scope: [
      { folder: "sheets/01", sheetNumber: "Q-101", viewId: "lower-wall-quantities" },
      { folder: "sheets/02", sheetNumber: "Q-102", viewId: "upper-wall-quantities" },
    ],
  });
  expect(receipt.outputs).toHaveLength(6);
  expect(receipt.scope[0].measuredElementIds).not.toEqual(receipt.scope[1].measuredElementIds);
  expect(JSON.stringify(receipt)).not.toContain("Q-103");
  for (const [i, expectedLength] of [5.432, 10].entries()) {
    const folder = `sheets/0${i + 1}`;
    const report = json(files, `${folder}/report.json`);
    const pdf = await PDFDocument.load(required(files, `${folder}/drawing.pdf`));
    const workbook = unzipSync(required(files, `${folder}/quantities.xlsx`));
    expect(report.identity).toEqual(receipt.identity);
    expect(report.lines.find((line: { measure: string }) => line.measure === "qto.length")).toMatchObject({ value: expectedLength, unit: "m" });
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toContain(receipt.scope[i].sheetNumber);
    expect(pdf.getKeywords()).toContain(receipt.identity.snapshotSha256);
    expect(strFromU8(required(workbook, "xl/worksheets/sheet2.xml"))).toContain(i === 0 ? "CENTRELINE M" : "UPPER CENTRELINE M");
    const amounts = strFromU8(required(workbook, "xl/worksheets/sheet3.xml"));
    expect(amounts).toContain(`<v>${expectedLength}</v>`);
    expect(amounts.toLowerCase()).not.toMatch(/unit price|rate|extended cost/);
  }
  for (const output of receipt.outputs) {
    const bytes = required(files, output.name);
    expect(output.length).toBe(bytes.length);
    expect(output.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  }
  const selections = readQuantityPackageSelection(new TextEncoder().encode(JSON.stringify(selected)));
  expect((await makeQuantityPackageSet(model, { revision: 1, selections })).bytes).toEqual(zip);
  const wall = Object.values(model.elements).find((element) => element.kind === "wall" && element.end.x === 10000);
  if (wall?.kind !== "wall") throw new Error("Missing upper wall");
  const edited = { ...model, elements: { ...model.elements, [wall.id]: { ...wall, end: { ...wall.end, x: 12000 } } } };
  await expect(makeQuantityPackageSet(edited, { revision: 1, selections, snapshotSha256: receipt.identity.snapshotSha256 })).rejects.toThrow("snapshot hash");
  const newBundle = unzipSync((await makeQuantityPackageSet({ ...edited, revision: asRevision(2) }, { revision: 2, selections })).bytes);
  expect(json(newBundle, "sheets/02/report.json").lines[0].value).toBe(12);
  expect(json(unzipSync(zip), "sheets/02/report.json").lines[0].value).toBe(10);
}, 60_000);

test("a repeated JSON field cannot silently replace a selected sheet or schedule", async () => {
  // Supply the original file bytes. Re-serializing an object would already have discarded the first key.
  for (const source of [
    '[{"sheet":"Q-103","sheet":"Q-101","schedule":"lower-wall-quantities"}]',
    String.raw`[{"sheet":"Q-101","schedule":"lower-wall-quantities"},{"sheet":"Q-102","schedule":"missing","sched\u0075le":"upper-wall-quantities"}]`,
  ]) {
    const result = await cli({ readFile: async () => new TextEncoder().encode(source) }, setArgs);
    expect(result.code).toBe(1);
    expect(result.errors.join(" ")).toContain("exactly once");
    expect(result.files.has("handoff.zip")).toBe(false);
    expect(result.files.get("model.json")).toEqual(result.source);
  }
}, 60_000);

test("selection field names may be escaped and punctuation inside values stays literal", () => {
  const source = String.raw`[{"sched\u0075le":"view:\"upper\"\\north","sheet":"Q:101"}]`;
  expect(readQuantityPackageSelection(new TextEncoder().encode(source))).toEqual([
    { sheet: "Q:101", viewId: 'view:"upper"\\north' },
  ]);
});

test("an invalid second pair, duplicate sheet alias, or mixed selection mode never reserves a package", async () => {
  for (const [selection, message] of [
    [[selected[0], { sheet: "Q-102", schedule: "lower-wall-quantities" }], "Selection 2 (Q-102)"],
    [[selected[0], { sheet: "qto-sheet", schedule: "lower-wall-quantities" }], "Select each saved sheet only once"],
    [[selected[0], { sheet: "Q-102" }], "1 to 12 explicit"],
  ] as const) {
    const result = await cli({}, setArgs, selection);
    expect(result.code).toBe(1);
    expect(result.errors.join(" ")).toContain(message);
    expect(result.files.has("handoff.zip")).toBe(false);
  }
  const mixed = await cli({}, [...setArgs, "--sheet", "Q-101"], selected);
  expect(mixed.errors.join(" ")).toContain("--selection");
  expect(mixed.files.has("handoff.zip")).toBe(false);
});

test("formula-like or XML-looking drawing data stays in text cells", () => {
  const xlsx = staticWorkbook([{ name: "Text", cells: [["=1+1", '<>&"\'', "_xABCD_"], [1]] }]);
  const sheet = strFromU8(required(unzipSync(xlsx), "xl/worksheets/sheet1.xml"));
  expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1');
  expect(sheet).toContain("&lt;&gt;&amp;&quot;&apos;");
  expect(sheet).toContain("_x005F_xABCD_");
  expect(sheet).not.toContain("<f>");
});

test("a cold process can read takeoff fields after first-party class installation", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { fieldProviderRegistry, qtoFieldProvider } from "@permitzip/bim-kernel";
    import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
    // Warm the kernel-only field cache before the host installs its classes.
    qtoFieldProvider();
    installFirstPartyAddOns();
    if (fieldProviderRegistry().field("arch.wall", "qto.area_net")?.unit !== "m2") process.exit(1);
  `], { cwd: repoRoot, encoding: "utf8", timeout: 45_000 });
  expect(result.error).toBeUndefined();
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
}, 60_000);

test("an empty selection cannot silently fall back to a single sheet", async () => {
  const result = await cli({}, [...args, "--selection", ""]);
  expect(result.code).toBe(2);
  expect(result.errors.join(" ")).toContain("--selection");
  expect(result.files.has("handoff.zip")).toBe(false);
});

test("quantity packages preserve simplified-geometry warnings with the exported drawing", async () => {
  const warning = "The solid geometry engine didn't load. Check the simplified drawing.";
  const mcp = await import("@permitzip/bim-mcp");
  const load = jest.mocked(mcp.solidEngineFor).mockResolvedValue(warning);
  try {
    for (const result of [await cli(), await cli({}, setArgs, selected)]) {
      expect(result.code).toBe(0);
      expect(result.errors).toEqual([warning]);
      expect(JSON.parse(result.output.join("")).receipt.warnings).toEqual([warning]);
      const zip = result.files.get("handoff.zip");
      if (!zip) throw new Error("Missing quantity package");
      expect(json(unzipSync(zip), "receipt.json").warnings).toEqual([warning]);
    }
  } finally {
    load.mockImplementation(jest.requireActual("@permitzip/bim-mcp").solidEngineFor);
  }
}, 120_000);

test("the measured-from words say which footings have an assumed thickness", async () => {
  const source = `import { building, defineScript, documents, units } from "@permitzip/bim-script";
const mm = units.mm;
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
  const pad = (id: string, x: number, values: Record<string, number>) => ctx.edit({ type: "create_element", elementId: id, levelId: level, kind: "component", category: "footing",
    classId: "struct.footing_pad", placement: { kind: "point", position: { x, y: 0 } }, size: { widthMm: 2000, depthMm: 2000 }, values });
  pad("pad-a", 0, {});
  pad("pad-b", 5000, { "struct.footing_thickness_mm": 600 });
  const sheet = documents.sheet(ctx, { id: "s", number: "Q-1", name: "Footings" });
  const schedule = documents.schedule(ctx, { id: "footings", name: "Footings", classes: ["struct.footing_pad"], totals: true,
    columns: ["qto.group", { id: "v", kind: "field", path: "qto.volume", heading: "VOLUME", total: true, unit: "m3" }] });
  documents.place(ctx, sheet, schedule, { x: mm(400), y: mm(265) });
} });`;
  const { model: footings } = await runExample(source, { repoRoot, modelId: "assumed-footings" });
  const { bytes } = await makeQuantityPackage(footings, { sheet: "Q-1", viewId: "footings", revision: footings.revision });
  const lines = json(unzipSync(bytes), "report.json").lines.filter((l: { measure: string }) => l.measure === "qto.volume");
  const assumed = lines.filter((l: { basis: string }) => l.basis.endsWith("; for 1 of 1, no thickness stated, so 18 in. (457 mm) is assumed"));
  expect(assumed.flatMap((l: { contributors: { elementId: string }[] }) => l.contributors.map((c) => c.elementId))).toEqual(["pad-a"]);
  expect(lines).toHaveLength(2);
}, 120_000);
