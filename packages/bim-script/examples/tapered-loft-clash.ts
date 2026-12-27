// SPDX-License-Identifier: Apache-2.0
/** Preview two probes in the bounding box of the tapered transition on G-909. */
import { checks, defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const transition = ctx.model.find("g909-transition");
    if (transition?.kind !== "part") {
      ctx.report("Open Showcase", "Use the G-909 transition TR-1 for this check.");
      return;
    }
    ctx.note({ publicNote: "Check two trial probes against the tapered transition on G-909." });
    const size = units.mm(40);
    const typeId = ctx.id("probe-type");
    const definition = parts.part("Trial probe", { type: "40 mm", category: "electrical_equipment" })
      .box({ length: size, width: size, height: size }).build();
    ctx.edit({ type: "save_part_types", label: "Trial probe", types: [{ typeId, definition }] });
    // At 225 mm along X, TR-1 spans roughly -72 to +334 mm in Y.
    // Both probes are inside its overall width. Only the first touches material.
    const ids = [transition.id];
    for (const [mark, across] of [["Inside TR-1", 150], ["Beside TR-1", -250]] as const) {
      const partId = ctx.id(mark === "Inside TR-1" ? "inside" : "beside");
      const position = { x: transition.position.x + 225, y: transition.position.y + across };
      ctx.edit({ type: "place_part", partId, typeId, levelId: transition.levelId, position, offsetMm: transition.offsetMm + 105, mark });
      ids.push(partId);
    }
    const report = checks.clashReport(ctx, { types: ["hard"], scope: "all", ids, detail: "full" });
    ctx.report("G-909 TR-1 and two probes", { ids, pairs: report.findings?.map(f => f.elementIds), count: report.total });
    ctx.label("Discard these trial probes after checking the tapered transition");
  },
});
