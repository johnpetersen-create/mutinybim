// SPDX-License-Identifier: Apache-2.0
// npm run example -- spec-reference-census
import { defineScript, documents, type SpecSheetTableSpec, type SpecTableOfContents } from "@permitzip/bim-script";

const spec: SpecSheetTableSpec = {
  kind: "spec_sheet",
  title: "Synthetic Handoff Specification Extract",
  columns: 2,
  widthMm: 420,
  sections: [
    {
      code: "08 71 00",
      heading: "Door Hardware",
      paragraphs: [
        "Coordinate keying and closers with Section 087100 and submit paint sample schedule per 09 91 00.",
      ],
    },
  ],
};

const specSource = {
  id: "synth-spec-extract",
  revision: "R2",
  digest: "sha512:" + "c".repeat(128),
};

const completeToc: SpecTableOfContents = {
  id: "synth-toc",
  revision: "R2",
  digest: "sha512:" + "a".repeat(128),
  coverage: "complete",
  coverageNote: "Complete synthetic table of contents manifest.",
  entries: [{ code: "08 71 00", title: "Door Hardware", anchor: "toc:p1:r1" }],
};

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.report("Complete fresh TOC", documents.censusSpecReferences(spec, completeToc, specSource));
    ctx.report("Partial TOC", documents.censusSpecReferences(spec, {
      ...completeToc,
      coverage: "partial",
      coverageNote: "Division 09 pages omitted from export.",
    }, specSource));
    ctx.report("Stale TOC", documents.censusSpecReferences(spec, {
      ...completeToc,
      revision: "R1",
      expectedRevision: "R2",
    }, specSource));
  },
});
