// SPDX-License-Identifier: Apache-2.0
/**
 * Independent outline and hatch/fill colours on 2D drafted regions (#525).
 *
 * Draws a red-hatched setback region with a navy dashed outline and a teal
 * solid-filled zone with a dark outline on a plan view placed on a sheet.
 * Outline colour (`colour`) and hatch/fill colour (`fillColour`) stay
 * independent, and Black-only print mode renders both in monochrome.
 */
import { building, defineScript, documents, drafting, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Draw 2D filled regions with independent outline and hatch/fill colours." },
  reads: { levels: true, kinds: ["view", "sheet"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const plan = documents.planView(ctx, {
      level,
      name: "Setback Plan",
      scale: 100,
      crop: { from: xy(0, 0), to: xy(60, 40) },
    });
    const sheet = documents.sheet(ctx, { number: "C-101", name: "Setback Colours", discipline: "civil" });
    documents.place(ctx, sheet, plan, { x: mm(260), y: mm(200) });

    // Red diagonal hatch with an independent blue dashed outline.
    const setbackId = drafting.region(ctx, {
      view: plan,
      rect: { corner: xy(5, 5), opposite: xy(28, 25) },
      hatch: "diagonal",
      pattern: "dashed",
      colour: "#2563eb",
      fillColour: "#dc2626",
    });

    // Green solid fill with an independent dark-orange outline.
    const zoneId = drafting.region(ctx, {
      view: plan,
      rect: { corner: xy(32, 5), opposite: xy(55, 25) },
      hatch: "solid",
      colour: "#ea580c",
      fillColour: "#16a34a",
    });

    ctx.report("Coloured regions", {
      viewId: plan,
      sheetId: sheet,
      setback: { id: setbackId, outlineColour: "#2563eb", fillColour: "#dc2626", hatch: "diagonal" },
      zone: { id: zoneId, outlineColour: "#ea580c", fillColour: "#16a34a", hatch: "solid" },
    });
    ctx.label("Add 2D regions with independent outline and hatch/fill colours");
  },
});
