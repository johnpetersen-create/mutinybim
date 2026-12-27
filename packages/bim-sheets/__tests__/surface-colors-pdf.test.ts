/**
 * @jest-environment node
 *
 * A shaded 3D view in the PDF: each surface in its own color, glass
 * see-through through one shared graphics state, and gray in a black and white
 * print.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { buildViewScene } from "@permitzip/bim-kernel";
import { rackModel } from "../../bim-kernel/__tests__/surface-color-fixture";
import { renderSheetPdfWith } from "../src/pdf-core";

async function printed(monochrome: boolean) {
  const scene = buildViewScene(rackModel().head, "v").scene;
  const pdf = await renderSheetPdfWith(scene, { title: "3D", modelRevision: scene.revision, snapshotSha256: "t", renderer: "t" }, null, null, null, { monochrome });
  const doc = await PDFDocument.load(pdf.bytes);
  const { node } = doc.getPage(0);
  const contents = node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  const text = streams.flatMap((s) => (s instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(s).decode())] : [])).join("\n");
  const states = node.Resources()?.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
  const opacities = (states?.keys() ?? []).flatMap((k) => { const ca = states!.lookup(k, PDFDict).lookupMaybe(PDFName.of("ca"), PDFNumber); return ca ? [ca.asNumber()] : []; });
  const fills = [...text.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) rg/g)].map((x) => x.slice(1, 4).map(Number) as [number, number, number]);
  return { scene, opacities, fills };
}

test("prints the panels red and blue, and all the glass with one opacity", async () => {
  const { scene, opacities, fills } = await printed(false);
  expect(fills.some(([r, , b]) => r > 3 * b)).toBe(true);
  expect(fills.some(([r, , b]) => b > 3 * r)).toBe(true);
  expect(scene.primitives.filter((p) => p.kind === "fill" && p.opacity === 0.4).length).toBeGreaterThan(0);
  expect(opacities.filter((ca) => ca < 1)).toEqual([0.4]);
});

test("a black and white print is all gray, glass still see-through", async () => {
  const { opacities, fills } = await printed(true);
  expect(fills.length).toBeGreaterThan(3);
  for (const [r, g, b] of fills) expect([g, b]).toEqual([r, r]);
  expect(opacities.filter((ca) => ca < 1)).toEqual([0.4]);
});
