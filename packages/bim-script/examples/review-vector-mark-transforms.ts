/**
 * Is each mark on a linked vector PDF a copy of the one I picked? Reads Showcase G-958's E-601 Device Marks
 * page, where mark A is the exemplar and B to F are candidates, five segments each in page order. A moved copy
 * always matches; a turned, scaled or mirrored one counts only when its box below is ticked. Counts and places
 * nothing.
 */
import { defineScript, documents, type VectorMarkTransform } from "@permitzip/bim-script";

const UNDERLAY = "underlay-g958-device-marks";
const MARKS = ["A", "B", "C", "D", "E", "F"];
/** Mark n is segments 5n to 5n + 4. */
const segmentsOf = (n: number) => [0, 1, 2, 3, 4].map((i) => n * 5 + i);

export default defineScript({
  kind: "layout",
  reads: { kinds: ["drawing_underlay"] },
  parameters: {
    allow_turn: { type: "boolean", label: "Count a mark turned a quarter turn", default: false },
    allow_scale: { type: "boolean", label: "Count a mark scaled uniformly (0.5x to 2x)", default: false },
    allow_mirror: { type: "boolean", label: "Count a mirrored mark", default: false },
  },
  run(ctx, values) {
    if (!documents.underlays(ctx).some((u) => u.id === UNDERLAY)) {
      ctx.report("Vector marks", "Open the Showcase: this reads the E-601 marks page on sheet G-958.");
      return;
    }
    const allow: VectorMarkTransform[] = [
      ...(values.allow_turn ? ["quarter_turn" as const] : []),
      ...(values.allow_scale ? ["uniform_scale" as const] : []),
      ...(values.allow_mirror ? ["mirror" as const] : []),
    ];
    const results = MARKS.slice(1).map((mark, i) => {
      const r = documents.reviewUnderlayVectorMarks(ctx, { underlayId: UNDERLAY, exemplar: segmentsOf(0), candidate: segmentsOf(i + 1), allow });
      return { mark, status: r.status, transform: "transform" in r ? r.transform : null, reason: r.reason };
    });
    ctx.report("Copies of mark A", { allowed: allow, matches: results.filter((r) => r.status === "match").map((r) => r.mark), results });
    ctx.label("Compare PDF marks with an exemplar");
  },
});
