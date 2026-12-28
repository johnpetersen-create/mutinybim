// SPDX-License-Identifier: Apache-2.0
/**
 * Read a PCF piping file as reference linework: straight pipes only, nothing placed.
 *
 * A short synthetic PCF (one pipeline, millimetre coordinates, bore in inches) holds three straight pipes, one
 * elbow and a pipe whose second end point is malformed. documents.pcfLinework reads it on Showcase twice: first in the file's
 * own coordinates, then through the frame of a linked DXF of the same plant area, placed on Level 1 with its
 * origin away from the building. The report lists each pipe's source line, end points in model millimetres and
 * nominal bore (as written and in mm), the units the file declared, and what was not read: the elbow (not read
 * yet) and the malformed pipe, each with its line. Nothing is guessed and nothing is placed.
 *
 * A PCF with no units, units after the pipeline, a control character or a file past the reader's limits is
 * refused with the line, not partly read.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server ("run this script"), or
 * `npm run example -- pcf-linework`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

// A synthetic PCF, in the order an Isogen-style export writes it.
const PCF = [
  "ISOGEN-FILES ISOGEN.FLS",
  "UNITS-BORE INCH",
  "UNITS-CO-ORDS MM",
  "PIPELINE-REFERENCE CW-101",
  "PIPE",
  "    END-POINT 1000 2000 3000 4",
  "    END-POINT 7000 2000 3000 4",
  "    ITEM-CODE PIPE-4-CS",
  "ELBOW",
  "    END-POINT 7000 2000 3000 4",
  "    END-POINT 7152 2152 3000 4",
  "PIPE",
  "    END-POINT 7152 2152 3000 4",
  "    END-POINT 7152 6152 3000 4",
  "PIPE",
  "    END-POINT 7152 6152 3000 2",
  "    END-POINT 7152 6152 6000 2",
  "PIPE",
  "    END-POINT 7152 6152 6000 2",
  "    END-POINT 7152 6152 NORTH 2",
].join("\n");

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    const source = documents.pcfLinework(ctx, { text: PCF });

    const round = (p: { readonly x: number; readonly y: number; readonly z: number }) => [p.x, p.y, p.z].map((n) => Math.round(n));
    ctx.report("PCF read (file coordinates)", {
      pipelines: source.pipelines,
      units: source.units,
      pipes: source.pipes.map((p) => ({ line: p.sourceLine, start: round(p.start), end: round(p.end), bore: `${p.bore} in`, boreMm: p.boreMm })),
      skipped: source.skipped,
      notRead: source.notRead.map((r) => `line ${r.line} ${r.kind}: ${r.reason}`),
      digest: source.digest,
    });
    const drawing = documents.underlays(ctx).find((u) => u.id === "p118-plant-area-dxf");
    if (!drawing) return;
    const placed = documents.pcfLinework(ctx, { text: PCF, underlay: drawing.id });
    ctx.report("PCF read (through the linked drawing)", {
      underlay: placed.underlayId,
      frame: placed.frame,
      pipes: placed.pipes.map((p) => ({ line: p.sourceLine, start: round(p.start), end: round(p.end) })),
    });
  },
});
