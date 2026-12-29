/**
 * Zoning envelope on the Showcase's Parcel B-1: the buildable footprint its
 * setbacks leave, derived from the parcel outline instead of drawn by hand.
 * Each parcel edge gets a role, in outline order from the first point: the
 * south edge is the front, then the east side, the north rear and the west
 * side. The front and side setbacks are made up for this example and say so.
 * The rear setback is the 12 ft stored on the parcel and is not marked
 * verified, so the footprint is shown but the result stays not_checked, the
 * way the C-117 sheet shows it. A second run asks for a 25 ft front setback:
 * the setback zone drawn on C-100 no longer fits, and the read says by how
 * much. Reads only; writes nothing.
 *
 * Run: npm run example -- zoning-envelope --showcase
 */
import { defineScript, civil, units, type CivilZoningEnvelopeSpec } from "@permitzip/bim-script";

const table = "Synthetic C-2 zoning table for the Showcase (made-up figures)";
const sf = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "ft2")));

export default defineScript({
  kind: "layout",
  reads: { kinds: ["zone"] },
  parameters: {},
  run(ctx) {
    ctx.label("Derive Parcel B-1's buildable footprint from its setbacks");
    const spec: CivilZoningEnvelopeSpec = {
      display: "imperial",
      edges: ["front", "side", "rear", "side"],
      setbacks: {
        front: { value: units.ft(15), source: table + ", front yard", verified: true },
        side: { value: units.ft(10), source: table + ", side yard", verified: true },
        rear: { fromParcel: true },
      },
    };
    const env = civil.zoningEnvelope(ctx, "civil-parcel-1", spec);
    ctx.report("Parcel B-1 envelope", {
      state: env.state,
      geometry: env.geometry,
      parcelSf: sf(env.parcelArea),
      footprintSf: sf(env.footprintArea),
      edges: env.edges.map((e) => `${e.index} ${e.role}: ${e.setback ? units.in_(e.setback, "ft") : "-"} ft (${e.source ?? "not stated"}${e.verified ? "" : ", unverified"})`),
      drawn: env.drawn?.message ?? null,
      reasons: env.reasons,
    });
    // Without the Showcase's parcel there is nothing to derive: the read says so.
    if (env.state === "blocked") return;

    const deeper = civil.zoningEnvelope(ctx, "civil-parcel-1", { ...spec, setbacks: { ...spec.setbacks, front: { value: units.ft(25), source: "What-if: a deeper front yard", verified: true } } });
    ctx.report("With a 25 ft front setback", { footprintSf: sf(deeper.footprintArea), drawn: deeper.drawn?.fit ?? null, message: deeper.drawn?.message ?? null });
  },
});
