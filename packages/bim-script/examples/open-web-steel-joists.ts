// SPDX-License-Identifier: Apache-2.0
/** Two coordination envelopes. All loads and dimensions are synthetic. */
import { building, defineScript, documents, structural, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["beam", "view", "element_type", "opening", "room"] },
  run(ctx) {
    const level = building.level(ctx, { name: "Example joist roof", elevation: units.ft(25) });
    const at = (x: number, y: number) => ({ x: units.ft(850 + x), y: units.ft(710 + y) });
    const girder = structural.steelJoist(ctx, {
      level, role: "girder", mark: "JG-1", from: at(0, 0), to: at(30, 0),
      width: units.in(12), depth: units.in(36),
      totalLoad: units.of("force", 8, "kip"), liveLoad: units.of("force", 3, "kip"),
    });
    const joist = structural.steelJoist(ctx, {
      level, role: "joist", mark: "J-1", from: at(15, 0), to: at(15, 40),
      width: units.in(6), depth: units.in(24), startOffset: units.in(24),
      totalLoad: units.of("line_load", 400, "plf"), liveLoad: units.of("line_load", 150, "plf"),
    });
    const name = "Example open-web steel joists";
    documents.schedule(ctx, {
      name, classes: ["struct.steel_joist", "struct.joist_girder"],
      columns: ["mark", "depth", "qto.length", "struct.joist_total", "struct.joist_live", "struct.panel_total", "struct.panel_live"],
      sort: ["mark"],
    });
    ctx.report("Specified gravity loads", { joist, girder, rows: documents.scheduleRows(ctx, name).rows.map(r => r.cells) });
    ctx.note({ publicNote: "Show a joist and girder as clearance envelopes. Loads are stated for coordination only." });
    ctx.label("Open-web steel joists and specified loads");
  },
});
