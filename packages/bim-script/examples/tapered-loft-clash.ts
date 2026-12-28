// SPDX-License-Identifier: Apache-2.0
/** Preview probes inside the bounding boxes of two parts on G-909: a tapered transition, and a sloped panel with a hole. */
import { checks, defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    const transition = ctx.model.find("g909-transition");
    const panel = ctx.model.find("g909-panel");
    if (transition?.kind !== "part" || panel?.kind !== "part") {
      ctx.report("Open Showcase", "Use the G-909 transition TR-1 and sloped panel RP-1 for this check.");
      return;
    }
    ctx.note({ publicNote: "Check trial probes against the tapered transition and the cut sloped panel on G-909." });
    const size = units.mm(40);
    const typeId = ctx.id("probe-type");
    const definition = parts.part("Trial probe", { type: "40 mm", category: "electrical_equipment" })
      .box({ length: size, width: size, height: size }).build();
    ctx.edit({ type: "save_part_types", label: "Trial probe", types: [{ typeId, definition }] });
    // At 225 mm along X, TR-1 spans roughly -72 to +334 mm in Y.
    // Both probes are inside its overall width. Only the first touches material.
    const ids: string[] = [transition.id];
    for (const [mark, across] of [["Inside TR-1", 150], ["Beside TR-1", -250]] as const) {
      const partId = ctx.id(mark === "Inside TR-1" ? "inside" : "beside");
      const position = { x: transition.position.x + 225, y: transition.position.y + across };
      ctx.edit({ type: "place_part", partId, typeId, levelId: transition.levelId, position, offsetMm: transition.offsetMm + 105, mark });
      ids.push(partId);
    }
    // RP-1 rises 400 mm over 1600 mm along Y and is 50 mm thick, with a 230 mm hole in its middle for a pipe.
    // All three probes are inside its box. One meets the hole's rim, one passes over the slope, one passes under it.
    for (const [mark, dx, dy, up] of [["Rim of RP-1", 125, 0, 205], ["Over RP-1", 300, -600, 250], ["Under RP-1", 300, 600, 100]] as const) {
      const partId = ctx.id(mark);
      const position = { x: panel.position.x + dx, y: panel.position.y + dy };
      ctx.edit({ type: "place_part", partId, typeId, levelId: panel.levelId, position, offsetMm: panel.offsetMm + up, mark });
      ids.push(partId);
    }
    ids.push(panel.id);
    const report = checks.clashReport(ctx, { types: ["hard"], scope: "all", ids, detail: "full" });
    ctx.report("G-909 TR-1, RP-1 and their probes", { ids, pairs: report.findings?.map(f => f.elementIds), count: report.total });
    ctx.label("Discard these trial probes after checking the transition and the panel");
  },
});
