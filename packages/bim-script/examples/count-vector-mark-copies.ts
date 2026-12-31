/**
 * Find every copy of a picked symbol on a linked vector PDF page, or in one room of it. Reads Showcase G-959's
 * E-602 Device Layout page, where mark A (segments 0 to 4) is the exemplar and the others are spread across two
 * rooms. A moved copy always counts; a turned, scaled or mirrored one counts only when its box below is ticked.
 * Each copy comes back with its segments, transform and centre, in page points and in model millimetres.
 * Counts and places nothing.
 */
import { defineScript, documents, type VectorMarkTransform } from "@permitzip/bim-script";

const UNDERLAY = "underlay-g959-device-layout";
/** Room 102 on the page, in points (PDF y up). */
const ROOM_102 = { minX: 220, minY: 20, maxX: 420, maxY: 180 };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {
    room_102_only: { type: "boolean", label: "Search room 102 only", default: false },
    include_attached: { type: "boolean", label: "Also find copies touching other linework (such as a leader)", default: false },
    allow_turn: { type: "boolean", label: "Count a mark turned a quarter turn", default: false },
    allow_scale: { type: "boolean", label: "Count a mark scaled uniformly (0.5x to 2x)", default: false },
    allow_mirror: { type: "boolean", label: "Count a mirrored mark", default: false },
  },
  run(ctx, values) {
    if (!documents.underlays(ctx).some((u) => u.id === UNDERLAY)) {
      ctx.report("Vector mark copies", "Open the Showcase: this reads the E-602 layout page on sheet G-959.");
      return;
    }
    const allow: VectorMarkTransform[] = [
      ...(values.allow_turn ? ["quarter_turn" as const] : []),
      ...(values.allow_scale ? ["uniform_scale" as const] : []),
      ...(values.allow_mirror ? ["mirror" as const] : []),
    ];
    const found = documents.findUnderlayVectorMarks(ctx, {
      underlayId: UNDERLAY,
      exemplar: [0, 1, 2, 3, 4],
      allow,
      ...(values.room_102_only ? { region: ROOM_102 } : {}),
      ...(values.include_attached ? { includeAttached: true } : {}),
    });
    if (found.status !== "searched") {
      ctx.report("Vector mark copies", found.reason);
      return;
    }
    const place = (c: (typeof found.copies)[number]) => ({
      segments: c.segments, transform: c.transform, ...(c.attached ? { attached: true } : {}), pageAt: c.at,
      modelAtMm: c.modelAt ? { x: Math.round(c.modelAt.x), y: Math.round(c.modelAt.y) } : null,
    });
    ctx.report("Copies of mark A", {
      summary: found.reason,
      counted: found.copies.length,
      copies: found.copies.map(place),
      needsOptIn: found.needsOptIn.map(place),
      leftOut: { notCopies: found.notCopies, otherShapes: found.otherShapes, crossingRegion: found.crossingRegion },
      ...(found.modelNote ? { modelNote: found.modelNote } : {}),
    });
    ctx.label("Count copies of a PDF symbol");
  },
});
