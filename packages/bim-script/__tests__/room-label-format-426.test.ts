// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The room label example, printed to SVG and PDF, and by itself on a view template (#426).
 */
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { DEFAULT_SETTINGS, buildSheetSceneFor, elementsOfKind, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState, type Revision, type SheetScene } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import example from "../examples/room-labels-on-one-line";
import { resolveValues, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

const LABELS = ["OFFICE", "101", "OFFICE 101", "MEETING ROOM", "102", "MEETING ROOM 102"];
const count = (words: readonly string[]) => LABELS.map((l) => words.filter((w) => w === l).length);

async function pdfWords(scene: SheetScene): Promise<string[]> {
  const doc = await PDFDocument.load((await renderSheetPdf(scene, { title: "A-952", modelRevision: 1, snapshotSha256: "t", renderer: "test" })).bytes);
  const contents = doc.getPage(0).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return streams.flatMap((s) => (s instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(s).decode())] : []))
    .flatMap((t) => [...t.matchAll(/<([0-9A-Fa-f]*)> Tj/g)].map((x) => Buffer.from(x[1] ?? "", "hex").toString("latin1")));
}

it("prints each format on its own plan, the same in SVG and PDF, and leaves the rooms alone", async () => {
  const empty: ModelState = { modelId: "rooms-426", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], serverProtocol().features), values: resolveValues(example.manifest), scriptHash: "rooms-426" });
  if (out.kind !== "edits") throw new Error("the example made no edits");
  const model = withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, empty));
  expect(elementsOfKind(model.elements, "space").map((s) => `${s.number} ${s.name}`).sort()).toEqual(["101 Office", "102 Meeting room"]);
  const sheet = elementsOfKind(model.elements, "sheet")[0];
  if (!sheet) throw new Error("no sheet");
  const scene = buildSheetSceneFor(model, sheet.id, { projectName: "Rooms" });
  const want = [2, 2, 1, 2, 2, 1];
  expect(count([...sceneToSvg(scene).matchAll(/>([^<>]+)<\/t/g)].map((x) => (x[1] ?? "").trim()))).toEqual(want);
  expect(count(await pdfWords(scene))).toEqual(want);
});
