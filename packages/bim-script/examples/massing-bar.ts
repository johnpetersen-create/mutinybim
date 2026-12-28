/**
 * Massing bar: one massing option on Showcase Lot M-1, a 160 x 60 ft bar of
 * one retail storey and three residential storeys, written as ordinary slabs
 * tagged with their use in a group of its own, and checked against the lot's
 * zoning envelope (setbacks, height, coverage, FAR) and a 40,000 sf target.
 * It fits the envelope but falls 1,600 sf short of the target, and says so.
 * The zoning figures are made up. Run each option on its own branch to
 * compare them.
 *
 * Run: npm run example -- massing-bar --showcase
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
  notes: { publicNote: "Stack a bar massing option on Lot M-1 and check it against the lot's zoning envelope." },
  run(ctx) {
    ctx.label("Massing option: a bar on Lot M-1");
    const option = building.stackFloors(ctx, {
      outline: [lot(20, 30), lot(180, 30), lot(180, 90), lot(20, 90)],
      level: "Level 1",
      group: "massing-example-bar",
      groupName: "Example: bar",
      visibility: "hide",
      bands: [
        { storeys: 1, use: "retail", floorToFloor: ft(16) },
        { storeys: 3, use: "residential", floorToFloor: ft(11) },
      ],
      target: units.of("area", 40_000, "ft2"),
      envelope,
    });
    ctx.report("Bar option", {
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
