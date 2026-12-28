/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

const expected = {
  page: 1, sheetNumber: "A-124", paper: { widthMm: 841, heightMm: 594 }, paperToleranceMm: 1,
  titleBlock: { region: { left: 0.6, top: 0.7, right: 1, bottom: 1 }, numberText: "A-124",
    titleText: "SYNTHETIC LEVEL PLAN", revisionText: "REV R2" },
  scale: { denominator: 100, modelDistanceMm: 10000, firstLabel: "PLOT CONTROL A", secondLabel: "PLOT CONTROL B", toleranceMm: 0.5 },
};

const pt = (mm: number) => mm * 72 / 25.4;

async function authorPdf(opts: { paper?: number; span?: number; titleOnPaper?: boolean; missing?: boolean; repeated?: boolean; crop?: number } = {}) {
  const scale = opts.paper ?? 1;
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([pt(841 * scale), pt(594 * scale)]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const titleAt = opts.titleOnPaper === false ? 250 : 700 * scale;
  for (const [text, x, y] of [
    ["A-124", titleAt, 95], ["SYNTHETIC LEVEL PLAN", titleAt, 85], ["REV R2", titleAt, 75],
    ["PLOT CONTROL A", 100, 250], [opts.missing ? "NO CONTROL" : "PLOT CONTROL B", 100 + (opts.span ?? 100), 250],
  ] as const) {
    page.drawText(text, { x: pt(x), y: pt(y), size: 12, font });
  }
  if (opts.repeated) page.drawText("PLOT CONTROL A", { x: pt(100), y: pt(400), size: 12, font });
  if (opts.crop) page.setCropBox(0, 0, pt(841 * opts.crop), pt(594 * opts.crop));
  return pdf.save();
}

it("checks original author bytes and refuses physical A1 shrink, content-only shrink, a cropped page, and unavailable title/scale evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-author-plot-"));
  await mkdir(join(dir, "receipts"));
  const expectation = join(dir, "expectation.json");
  await writeFile(expectation, JSON.stringify(expected));
  async function check(name: string, file: Uint8Array) {
    const pdf = join(dir, `${name}.pdf`), out = join(dir, "receipts", `${name}.json`);
    await writeFile(pdf, file);
    const result = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"),
      "plot-receipt", pdf, "--expect", expectation, "--out", out, "--json"], { encoding: "utf8", timeout: 20_000 });
    expect(result.error).toBeUndefined();
    if (!result.stdout.trim().startsWith("{")) throw new Error(result.stderr || result.stdout || "No plot receipt.");
    const receipt = JSON.parse(result.stdout);
    expect(JSON.parse(await readFile(out, "utf8"))).toEqual(receipt);
    expect(receipt).toMatchObject({ renderOrigin: "external_author_pdf", schema: "external-plot-receipt/v1", number: "A-124",
      source: { bytes: file.length, sha256: createHash("sha256").update(file).digest("hex") }, evidence: { page: 1 } });
    expect(new Uint8Array(await readFile(pdf))).toEqual(file);
    return { exit: result.status, receipt };
  }

  const original = await check("a1", await authorPdf());
  expect(original).toMatchObject({ exit: 0, receipt: { assessment: { status: "matches_selected_controls", issues: [] } } });
  expect(original.receipt.evidence.mediaPaper.widthMm).toBeCloseTo(841, 5);
  expect(original.receipt.assessment.measuredSpanMm).toBeCloseTo(100, 5);

  const smaller = await check("smaller", await authorPdf({ paper: 0.9, span: 90 }));
  expect(smaller).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review", issues: ["paper_size", "visible_size", "wrong_scale"] } } });
  const shifted = await check("fit-to-page", await authorPdf({ span: 90 }));
  expect(shifted).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review", issues: ["wrong_scale"] } } });
  expect(shifted.receipt.assessment.measuredSpanMm).toBeCloseTo(90, 5);
  expect(shifted.receipt.source.sha256).not.toBe(original.receipt.source.sha256);

  const cropped = await check("cropped", await authorPdf({ crop: 0.95 }));
  expect(cropped.receipt.evidence.mediaPaper.widthMm).toBeCloseTo(841, 5);
  expect(cropped.receipt.assessment.issues).toContain("visible_size");
  expect(cropped.receipt.assessment.issues).not.toContain("paper_size");

  const absent = await check("unobserved", await authorPdf({ titleOnPaper: false, missing: true }));
  expect(absent).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review",
    issues: ["title_block", "scale_unobserved"], measuredSpanMm: null } } });

  const repeated = await check("repeated", await authorPdf({ repeated: true }));
  expect(repeated).toMatchObject({ exit: 1, receipt: { evidence: { scaleAnchors: null }, assessment: { issues: ["scale_unobserved"], measuredSpanMm: null } } });
}, 90_000);

it("reads an author PDF without loading model commands, add-ons or rendering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-plot-files-"));
  const pdf = join(dir, "author.pdf"), expectation = join(dir, "expectation.json");
  await writeFile(pdf, await authorPdf());
  await writeFile(expectation, JSON.stringify(expected));
  const moduleUrl = (source: string) => "data:text/javascript," + encodeURIComponent(source);
  const loader = moduleUrl(`
    export function load(name, context, next) {
      const blocked = ["/bim-cli/src/cli.ts", "/bim-first-party/src/", "/bim-mcp-packs/src/index.ts",
        "/bim-kernel/src/index.ts", "/bim-sheets/src/index.ts"];
      if (blocked.some(path => name.includes(path))) throw new Error("Unexpected model import: " + name);
      return next(name, context);
    }
  `);
  const preload = moduleUrl(`import { register } from "node:module"; register(${JSON.stringify(loader)});`);
  const result = spawnSync(process.execPath, ["--import", preload, resolve("packages/bim-cli/bin/mutiny.mjs"),
    "plot-receipt", pdf, "--expect", expectation], { encoding: "utf8", timeout: 20_000 });
  expect(result.error).toBeUndefined();
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || "No plot receipt.");
  expect(JSON.parse(result.stdout)).toMatchObject({ number: "A-124", assessment: { status: "matches_selected_controls" } });
});
