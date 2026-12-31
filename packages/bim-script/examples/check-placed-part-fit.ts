// SPDX-License-Identifier: Apache-2.0
/**
 * Create a small synthetic layout on a level, then check only static candidate
 * positions of its original raised part. No saved pose is changed by the check.
 * A complete link inventory is needed to say clear; otherwise it stays unknown.
 * Run it: npm run example -- check-placed-part-fit
 */
import { building, checks, defineScript, equipment, parts, units, type PlacedPartFitSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check candidate placements of an existing raised part, not the route to them." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const { mm } = units;
    const level = building.level(ctx, { name: "Synthetic fit study", elevation: mm(1000) });
    const box = parts.part("Moving box", { type: "100 mm square", category: "generic" });
    box.box({ length: mm(100), width: mm(100), height: mm(100) });
    const low = parts.part("Low obstruction", { type: "12 mm high", category: "generic" });
    low.box({ length: mm(50), width: mm(50), height: mm(12) });
    const tall = parts.part("High obstruction", { type: "13 mm high", category: "generic" });
    tall.box({ length: mm(50), width: mm(50), height: mm(13) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.fit-moving", definition: box.build() },
      { typeId: "example.fit-low", definition: low.build() },
      { typeId: "example.fit-high", definition: tall.build() },
    ] });
    const moving = equipment.place(ctx, { level, type: "example.fit-moving", mark: "FIT-A", at: { x: mm(0), y: mm(0) }, height: mm(12.7) });
    equipment.place(ctx, { level, type: "example.fit-low", mark: "LOW", at: { x: mm(500), y: mm(0) }, height: mm(0) });
    const obstruction = equipment.place(ctx, { level, type: "example.fit-high", mark: "HIGH", at: { x: mm(1000), y: mm(0) }, height: mm(0) });
    const pose = (x: number, height = 12.7): PlacedPartFitSpec => ({
      partId: moving.id, at: { x: mm(x), y: mm(0) }, rotation: units.of("angle", 90, "deg"), height: mm(height),
    });
    for (const [label, spec] of [
      ["Above low obstruction", pose(500)], ["At high obstruction", pose(1000)],
      ["Far static destination", pose(1500)], ["Different height", pose(500, 0)],
    ] as const) {
      const result = await checks.placedPartFit(ctx, spec);
      ctx.report(label, "candidate" in result
        ? { state: result.state, staticOnly: result.staticOnly, contacts: result.check.contacts.map(c => c.obstacleId === obstruction.id ? "HIGH" : c.obstacleId), unresolved: result.check.unresolved, heightMm: result.candidate.offsetMm }
        : { state: result.state, reason: result.reason });
    }
    const travel = await checks.move(ctx, { partId: moving.id, kind: "slide", localAxis: [1, 0, 0], from: mm(0), to: mm(1500) });
    ctx.report("Straight route to far destination", { state: travel.state, meets: travel.contacts.map(c => c.obstacleId === obstruction.id ? "HIGH" : c.obstacleId) });
    ctx.label("Static candidate fit is not delivery clearance");
  },
});
