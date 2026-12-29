// SPDX-License-Identifier: Apache-2.0
/** Synthetic straight spokes: choose Any heading for this pipe system only. */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

const { mm } = units;
const point = (r: number, deg: number) => ({ x: mm(r * Math.cos(deg * Math.PI / 180)), y: mm(r * Math.sin(deg * Math.PI / 180)) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Synthetic separate straight spokes demonstrate independent plan headings, not a connected or sized network." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Synthetic fan plan", elevation: mm(30000), buildingStory: false });
    const system = { id: "example-skew-water", kind: "domestic_cold_water", name: "Synthetic skew-water" } as const;
    const size = routes.pipe(units.in(1), "copper");
    const spoke = (deg: number, first = false) => routes.along(ctx, {
      id: `example-skew-${deg}`, level, domain: "pipe", size,
      system: { ...system, ...(first ? { planHeadings: "any" as const } : {}) },
      height: mm(2500), points: [point(10000, deg), point(16000, deg)],
    });
    spoke(10, true);
    spoke(15);
    // Null restores the standard heading rule; it does not move existing geometry.
    plumbing.setSystemDesign(ctx, system.id, { planHeadings: null });
    plumbing.setSystemDesign(ctx, system.id, { planHeadings: "any" });
    spoke(21.3);
    ctx.report("Straight plan headings, degrees", [10, 15, 21.3]);
    ctx.report("Fitting turns unchanged", routes.legalAngles({ domain: "pipe", systemKind: system.kind, size, planHeadings: "any" }).turnAnglesDeg);
    ctx.label("Drew three synthetic water spokes; separate headings, normal elbow turn rules");
  },
});
