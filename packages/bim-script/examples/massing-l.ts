/**
 * Massing L: an L-shaped option on Showcase Lot M-1, one retail storey and
 * four residential storeys, checked against the lot's zoning envelope, then
 * placed on a new sheet as a live massing fit block that checks the option
 * again every time the sheet draws or prints. The zoning figures are made up.
 *
 * Run: npm run example -- massing-l --showcase
 */
import { building, civil, defineScript, documents, units, type MassingEnvelopeSpec } from "@permitzip/bim-script";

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
  notes: { publicNote: "Stack an L massing option on Lot M-1, check it against the zoning envelope and place its live fit on a sheet." },
  run(ctx) {
    ctx.label("Massing option: an L on Lot M-1, with its live fit on a sheet");
    const option = building.stackFloors(ctx, {
      outline: [lot(15, 20), lot(175, 20), lot(175, 95), lot(115, 95), lot(115, 60), lot(15, 60)],
      level: "Level 1",
      group: "massing-example-l",
      groupName: "Example: L",
      visibility: "hide",
      bands: [
        { storeys: 1, use: "retail", floorToFloor: ft(15) },
        { storeys: 4, use: "residential", floorToFloor: ft(11) },
      ],
      target: units.of("area", 40_000, "ft2"),
      envelope,
    });
    // The same check, read on its own and placed on a sheet as a live block.
    const fit = civil.massingFit(ctx, "massing-lot", { group: option.group, controls: envelope.controls, target: units.of("area", 40_000, "ft2") });
    const sheet = documents.sheet(ctx, { number: "C-122", name: "MASSING OPTION B (LIVE)", discipline: "civil" });
    civil.placeMassingFit(ctx, sheet, { x: units.mm(45), y: units.mm(60) }, "massing-lot", { group: option.group, controls: envelope.controls, target: units.of("area", 40_000, "ft2") }, { title: "OPTION B: L" });
    if (fit.envelope !== option.envelope) throw new Error("The fit read twice should agree.");
    ctx.report("L option", {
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
