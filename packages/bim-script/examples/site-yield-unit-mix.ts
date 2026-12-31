/**
 * Site yield study with an explicit unit mix, upper-storey step-backs, and a
 * buildable footprint derived directly from parcel setbacks (without needing a
 * drawn setback zone). Runs on the Showcase's Parcel B-1 using made-up C-2
 * zoning figures, reporting per-storey gross/net areas, per-type whole unit
 * counts with residual area, and per-type parking stalls. Reads only; writes
 * nothing.
 *
 * Run: npm run example -- site-yield-unit-mix --showcase
 */
import { defineScript, civil, units } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["zone"] },
  parameters: {},
  run(ctx) {
    ctx.label("Work Parcel B-1 yield with unit mix, step-backs and derived setbacks");
    const study = civil.yieldStudy(ctx, "civil-parcel-1", {
      display: "imperial",
      envelope: {
        edges: ["front", "side", "rear", "side"],
        setbacks: {
          front: { value: units.ft(15), source: table + ", front setback", verified: true },
          side: { value: units.ft(10), source: table + ", side setback", verified: true },
          rear: { value: units.ft(15), source: table + ", rear setback", verified: true },
        },
      },
      controls: {
        maxHeight: { value: units.ft(65), source: table + ", maximum height", verified: true },
        maxFar: { value: 2.5, source: table + ", maximum FAR", verified: true },
        maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
      },
      floorToFloor: { ground: units.ft(15), typical: units.ft(10.5) },
      stepBacks: [
        { fromStorey: 4, inset: units.ft(15), source: table + ", upper-storey step-back above 3rd floor" },
      ],
      efficiency: 0.82,
      unitMix: [
        { name: "Studio", area: units.of("area", 550, "ft2"), share: 0.25, parkingPerUnit: 0.75 },
        { name: "1BR", area: units.of("area", 750, "ft2"), share: 0.50, parkingPerUnit: 1.0 },
        { name: "2BR", area: units.of("area", 1050, "ft2"), share: 0.25, parkingPerUnit: 1.5 },
      ],
      basis: "Showcase multifamily test-fit assumptions (made up)",
    });
    ctx.report("Parcel B-1 unit-mix yield", {
      state: study.state,
      footprintSource: study.footprintSource,
      storeys: study.storeys,
      grossSf: study.grossArea ? Math.round(units.in_(study.grossArea, "ft2")) : null,
      netSf: study.netArea ? Math.round(units.in_(study.netArea, "ft2")) : null,
      residualSf: study.residualNetArea ? Math.round(units.in_(study.residualNetArea, "ft2")) : null,
      units: study.units,
      stalls: study.stalls,
      binding: study.binding,
      bindingMessage: study.bindingMessage,
      unitMixBreakdown: study.unitMixBreakdown?.map((r) => ({
        name: r.name, units: r.units, stalls: r.stalls,
      })),
      storeyBreakdown: study.storeyBreakdown?.map((s) => ({
        storey: s.storey, stepBack: s.stepBack,
        grossSf: Math.round(units.in_(s.grossArea, "ft2")),
        binding: s.binding,
      })),
    });
  },
});
