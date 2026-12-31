/**
 * Turn Showcase Parcel B-1's site yield study into a reviewable block massing
 * staged as ordinary levels, floor slabs and a roof slab in a named group, and
 * verify full zoning envelope compliance with civil.massingFit in the preview.
 * Uses made-up C-2 zoning controls with an upper-storey step-back above the
 * 3rd floor and mixed-use retail/residential occupancy tags.
 *
 * Run: npm run example -- yield-to-massing --showcase
 */
import { defineScript, civil, units } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";
const sf = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft2")));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Generate a reviewable block massing on Showcase Parcel B-1 directly from its site yield study and verify envelope compliance." },
  run(ctx) {
    ctx.label("Build a reviewable block massing from Parcel B-1's site yield study");
    const studySpec = {
      display: "imperial" as const,
      controls: {
        maxHeight: { value: units.ft(65), source: table + ", maximum height", verified: true },
        maxFar: { fromParcel: true as const, verified: true },
        maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
      },
      floorToFloor: { ground: units.ft(15), typical: units.ft(10.5) },
      stepBacks: [
        { fromStorey: 4, inset: units.ft(15), source: table + ", upper-storey step-back above 3rd floor" },
      ],
      efficiency: 0.82,
      unitSize: units.of("area", 850, "ft2"),
      parkingPerUnit: 1,
      basis: "Showcase test-fit assumptions (made up)",
    };
    const check = civil.yieldStudy(ctx, "civil-parcel-1", studySpec);
    // Without the Showcase's parcel and setback zone there is nothing to stage.
    if (check.state === "blocked") {
      ctx.report("Parcel B-1 yield massing", { state: check.state, reasons: check.reasons });
      return;
    }
    const massing = civil.yieldMassing(
      ctx,
      "civil-parcel-1",
      studySpec,
      {
        group: "parcel-b1-yield-massing",
        groupName: "Parcel B-1 yield massing",
        visibility: "hide",
        groundUse: "retail",
        use: "residential",
      },
    );

    ctx.report("Parcel B-1 yield massing", {
      groupId: massing.groupId,
      storeysBuilt: massing.storeysBuilt,
      levelIds: massing.levelIds,
      floorSlabIds: massing.floorSlabIds,
      roofSlabId: massing.roofSlabId,
      heightFt: Math.round(units.in_(massing.height, "ft") * 10) / 10,
      studyGrossSf: sf(massing.study.grossArea),
      builtGrossSf: sf(massing.grossArea),
      units: massing.study.units,
      stalls: massing.study.stalls,
      binding: massing.study.binding,
      fit: {
        state: massing.fit.state,
        envelope: massing.fit.envelope,
        breaches: massing.fit.breaches.map((b) => b.message),
        checks: massing.fit.checks.map((c) => `${c.label}: ${c.value} vs ${c.limit} (${c.result})`),
      },
    });
  },
});
