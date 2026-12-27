// Read page 1 of the PDF named on the command line with PDF.js and print what
// `extractPdfVectorsFromOps` takes, as JSON: the operator list, PDF.js's OPS
// table, the text items and the page size. Jest cannot load PDF.js's ES
// modules in-process, so the vector-PDF tests run this in a child node.
import { readFileSync } from "node:fs";

globalThis.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

const data = new Uint8Array(readFileSync(process.argv[2]));
const task = pdfjs.getDocument({ data, useSystemFonts: false, isEvalSupported: false, verbosity: 0 });
const doc = await task.promise;
const page = await doc.getPage(1);
const vp = page.getViewport({ scale: 1 });
const [opList, text] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
const plain = (v) => (ArrayBuffer.isView(v) ? Array.from(v) : Array.isArray(v) ? v.map(plain) : v);
process.stdout.write(
  JSON.stringify({
    OPS: pdfjs.OPS,
    opList: { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray.map(plain) },
    textItems: text.items.map((t) => ({ str: t.str, transform: t.transform, height: t.height })),
    width: vp.width,
    height: vp.height,
  }),
);
await task.destroy();
