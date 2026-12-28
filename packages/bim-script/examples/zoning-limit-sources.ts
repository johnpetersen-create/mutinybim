// SPDX-License-Identifier: Apache-2.0
// npm run example -- zoning-limit-sources
import { building, civil, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["zone", "slab", "room", "space", "part"], calc: ["civil.site_statistics"] },
  parameters: {},
  run(ctx) {
    const { ft } = units;
    const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const parcel = civil.siteZone(ctx, { name: "Lot 7", purpose: "civil.parcel", level, outline: [at(0, 0), at(200, 0), at(200, 150), at(0, 150)] });
    building.floor(ctx, { level, points: [at(60, 50), at(140, 50), at(140, 110), at(60, 110)], thickness: ft(0.5) });

    // No limit is set yet. Built-in values stand in, so the result is CHECK with a warning, never PASS.
    const before = civil.siteStatistics(ctx, { parcelId: parcel });
    // The parcel names two limits. An option wins over the parcel for this one run.
    civil.setZoningRequirements(ctx, parcel, { maxFar: 0.5, maxImperviousPct: 80 });
    const after = civil.siteStatistics(ctx, { parcelId: parcel, maxImperviousPct: 70 });

    const read = (result: typeof before) => !result.ok ? result.reason : ({
      warnings: result.run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
      sources: result.run.steps[0]?.detail,
      status: result.run.values.find((v) => v.key === "status")?.value,
    });
    ctx.report("No limits set", read(before));
    ctx.report("Two set on the parcel, one given for this run", read(after));
    ctx.label("Show which zoning limits are set");
    ctx.note({ publicNote: "Take every limit from the local ordinance. The built-in values are placeholders." });
  },
});
