/**
 * Zoning envelope, 3D height cap, and live massing check on Showcase Parcel B-1:
 * derives the buildable footprint and 3D envelope prism from per-edge setbacks
 * and a 35 ft height cap (above grade), checks the drawn setback zone on C-100,
 * and checks the real modeled buildings against the derived envelope (setbacks,
 * height cap, lot coverage, and FAR) with `civil.checkZoning`.
 *
 * The front and side setbacks, height cap, lot coverage, and FAR are made-up
 * Showcase controls marked verified; the rear setback is read from the parcel
 * and left unverified so its check stays `not_checked` (never `pass`). A second
 * run tests a tighter 25 ft front setback and 20 ft height cap to show a stale
 * drawn setback zone and a failing height check. Reads only; writes nothing.
 *
 * Run: npm run example -- zoning-envelope --showcase
 */
import { defineScript, civil, units, type CivilZoningCheckSpec } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";
const sf = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft2")));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["zone", "slab", "wall", "architecture.roof"] },
  parameters: {},
  run(ctx) {
    ctx.label("Derive Parcel B-1's 3D buildable envelope and check modeled buildings against it");
    const spec: CivilZoningCheckSpec = {
      display: "imperial",
      edges: ["front", "side", "rear", "side"],
      setbacks: {
        front: { value: units.ft(15), source: table + ", front yard", verified: true },
        side: { value: units.ft(10), source: table + ", side yard", verified: true },
        rear: { fromParcel: true },
      },
      heightCap: { value: units.ft(35), basis: "grade", source: table + ", max height", verified: true },
      maxLotCoverage: { value: 45, source: table + ", max lot coverage", verified: true },
      maxFar: { fromParcel: true, source: table + ", max FAR (stored on parcel)", verified: true },
    };
    const env = civil.zoningEnvelope(ctx, "civil-parcel-1", spec);
    ctx.report("Parcel B-1 3D envelope", {
      state: env.state,
      geometry: env.geometry,
      approximate: env.approximate,
      parcelSf: sf(env.parcelArea),
      footprintSf: sf(env.footprintArea),
      maxEnvelopeVolumeM3: env.envelope3d ? Math.round(env.envelope3d.maxEnvelopeVolumeM3) : null,
      topElevFt: env.envelope3d ? Math.round(units.in_(env.envelope3d.topElevation, "ft")) : null,
      drawn: env.drawn?.message ?? null,
    });
    // Without the Showcase's parcel there is nothing to derive: the read says so.
    if (env.state === "blocked") return;

    const check = civil.checkZoning(ctx, "civil-parcel-1", spec);
    ctx.report("Parcel B-1 massing check", {
      overall: check.overall,
      lotAreaBasis: check.lotArea.basis,
      buildingHeightFt: check.building.height ? Math.round(units.in_(check.building.height, "ft") * 10) / 10 : null,
      controls: check.controls.map((c) => `${c.control}: ${c.result} (${c.value} vs ${c.limit}, verified=${c.verified})`),
    });

    const tighter = civil.checkZoning(ctx, "civil-parcel-1", {
      ...spec,
      setbacks: { ...spec.setbacks, front: { value: units.ft(25), source: "What-if: deeper front yard", verified: true } },
      heightCap: { value: units.ft(20), basis: "grade", source: "What-if: tighter 20 ft height cap", verified: true },
    });
    ctx.report("With tighter 25 ft front setback and 20 ft height cap", {
      overall: tighter.overall,
      drawnFit: tighter.envelope.drawn?.fit ?? null,
      heightRow: tighter.controls.find((c) => c.control === "height"),
    });
  },
});
