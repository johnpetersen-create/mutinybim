/**
 * Massing podium and tower: two retail storeys over the whole buildable
 * outline and a five-storey residential tower inset 25 ft from it, on
 * Showcase Lot M-1. The tower tops out at 87 ft, 12 ft over the 75 ft cap:
 * the option is drawn as asked, not trimmed, and the breach says by how much
 * and which slab. The zoning figures are made up.
 *
 * Run: npm run example -- massing-podium-tower --showcase
 */
import { building, defineScript, units, type MassingEnvelopeSpec } from "@permitzip/bim-script";

const ft = units.ft;
/** Lot M-1 sits far from the Showcase campus: a point given in feet from the lot's south-west corner. */
const lot = (x: number, y: number) => ({ x: units.mm(1_400_000 + x * 304.8), y: units.mm(-1_000_000 + y * 304.8) });
const table = "Synthetic zoning table for the Showcase massing lot (made-up figures)";
const envelope: MassingEnvelopeSpec = {
  parcel: "massing-lot",
  controls: {
    maxHeight: { value: ft(75), source: table + ", maximum height", verified: true },
    maxFar: { fromParcel: true, verified: true },
    maxCoveragePct: { value: 60, source: table + ", maximum lot coverage", verified: true },
  },
};
const sf = (m: Parameters<typeof units.in_>[0]) => Math.round(units.in_(m, "ft2"));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Stack a podium and tower massing option on Lot M-1 and report where it breaks the zoning envelope." },
  run(ctx) {
    ctx.label("Massing option: a podium and tower on Lot M-1");
    const option = building.stackFloors(ctx, {
      outline: [lot(15, 18), lot(185, 18), lot(185, 98), lot(15, 98)],
      level: "Level 1",
      group: "massing-example-tower",
      groupName: "Example: podium and tower",
      visibility: "hide",
      bands: [
        { storeys: 2, use: "retail", floorToFloor: ft(16) },
        // Measured in from the outline, not from the podium's edge.
        { storeys: 5, use: "residential", floorToFloor: ft(11), inset: ft(25) },
      ],
      target: units.of("area", 40_000, "ft2"),
      envelope,
    });
    ctx.report("Podium and tower option", {
      storeys: option.storeys,
      heightFt: Math.round(units.in_(option.height, "ft")),
      grossSf: sf(option.grossArea),
      target: option.target && { met: option.target.met, differenceSf: sf(option.target.difference) },
      envelope: option.envelope,
      breaches: option.breaches.map((b) => b.message),
      checks: option.fit?.checks.map((c) => `${c.label}: ${c.value} against ${c.limit} (${c.result})`),
    });
  },
});
