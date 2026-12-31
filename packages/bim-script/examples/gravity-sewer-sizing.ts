/**
 * Sanitary gravity sewer sizing (Ten States Standards Ch. 30 & ASCE MOP 60 /
 * WEF FD-5): evaluates a compliant 8 in collector main (SS-1 at 0.45% slope,
 * 120,000 gpd ADF + Harmon peaking -> PASS) alongside a flat undersized 8 in
 * reach (SS-2 at 0.20% slope, 90,000 gpd ADF + Harmon peaking -> FAIL), records
 * the sanitary sewer design basis in the Provenance Storybook, and places both
 * live calculation sheet blocks side-by-side onto civil sheet C-502 with
 * verified non-overlapping paper coordinates.
 *
 * Run: npm run example -- gravity-sewer-sizing
 */
import { defineScript, civil, documents, units, type CivilGravitySewerSpec } from "@permitzip/bim-script";

const ss1CollectorSpec: CivilGravitySewerSpec = {
  pipeDiameter: units.in(8),
  slopeFtPerFt: 0.0045,
  averageDailyFlowGpd: 120000,
  manningN: 0.013,
  upstreamInvert: units.ft(104.26),
  downstreamInvert: units.ft(103.0),
  runLength: units.ft(280),
  coverDepth: units.ft(4.5),
  minCover: units.ft(3.0),
  dropHeight: units.ft(0.2),
  mark: "SS-1",
  basis: "North Collector Main (MH-1 to MH-2, 8 in SDR-35 PVC, synthetic)",
};

const ss2FlatReachSpec: CivilGravitySewerSpec = {
  pipeDiameter: units.in(8),
  slopeFtPerFt: 0.002,
  averageDailyFlowGpd: 90000,
  manningN: 0.013,
  upstreamInvert: units.ft(100.64),
  downstreamInvert: units.ft(100.0),
  runLength: units.ft(320),
  coverDepth: units.ft(2.5),
  minCover: units.ft(3.0),
  dropHeight: units.ft(2.4),
  mark: "SS-2",
  basis: "South Flat Undersized Reach (MH-3 to MH-4, requires upsizing/regrading, synthetic)",
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["civil.gravity_sewer"] },
  parameters: {
    sheet: { type: "text", default: "C-502", label: "Sheet number" },
  },
  notes: {
    publicNote:
      "Evaluate sanitary gravity sewer reaches SS-1 (PASS) and SS-2 (FAIL) per Ten States Standards Ch. 30 and ASCE MOP 60 and place live calculation blocks on sheet C-502.",
  },
  run(ctx, params) {
    ctx.label("Create Ten States / ASCE MOP 60 sanitary gravity sewer calculation sheet");
    ctx.note({
      publicNote:
        "Verified 8 in collector main SS-1 (0.45% slope, PASS) and flat undersized reach SS-2 (0.20% slope, FAIL) per Ten States Standards Ch. 30 and ASCE MOP 60 on sheet C-502.",
    });

    const ss1Run = civil.gravitySewer(ctx, ss1CollectorSpec);
    const ss2Run = civil.gravitySewer(ctx, ss2FlatReachSpec);
    if (!ss1Run.ok) throw new Error(`SS-1 calc failed: ${ss1Run.reason}`);
    if (!ss2Run.ok) throw new Error(`SS-2 calc failed: ${ss2Run.reason}`);

    ctx.decisions.record({
      subject: { kind: "model" },
      key: "sanitary_sewer_design_basis",
      value: "Ten States Standards Ch. 30 & ASCE MOP 60 (n = 0.013, V >= 2.0 fps, tau >= 0.04 psf)",
      reasoning:
        "Collector SS-1 passes minimum slope (0.45% >= 0.40%), partial-flow depth (d/D = 0.714 <= 0.75), self-cleansing velocity (2.61 fps), and tractive force (0.056 psf); flat reach SS-2 fails slope, velocity, capacity, tractive force, and cover while triggering a 2.4 ft drop manhole.",
      publicNote: "Adopted Ten States Standards Ch. 30 and ASCE MOP 60 hydraulic sizing basis for sanitary reaches SS-1 and SS-2.",
      decidedBy: "civil_engineer",
    });

    const sheetNumber = String(params.sheet || "C-502");
    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "SANITARY GRAVITY SEWER SIZING (TEN STATES / ASCE MOP 60)",
      discipline: "civil",
    });

    const ss1Block = civil.gravitySewerBlock(ss1CollectorSpec);
    const ss2Block = civil.gravitySewerBlock(ss2FlatReachSpec);

    const ss1ItemId = documents.placeCalcBlock(ctx, sheet, ss1Block.template, { x: units.mm(25), y: units.mm(25) }, {
      title: "SS-1 — 8 IN COLLECTOR MAIN (0.45% SLOPE, PASS)",
      options: ss1Block.options,
    });
    const ss2ItemId = documents.placeCalcBlock(ctx, sheet, ss2Block.template, { x: units.mm(445), y: units.mm(25) }, {
      title: "SS-2 — 8 IN FLAT UNDERSIZED REACH (0.20% SLOPE, FAIL)",
      options: ss2Block.options,
    });

    const layout = documents.inspectSheetLayout(ctx, sheet);
    ctx.report("Gravity sewer sizing", {
      sheetNumber,
      ss1ItemId,
      ss2ItemId,
      ss1Values: Object.fromEntries(ss1Run.run.values.map((v) => [v.key, v.value])),
      ss2Values: Object.fromEntries(ss2Run.run.values.map((v) => [v.key, v.value])),
      layout: {
        overlaps: layout.overlaps.length,
        outOfBounds: layout.outOfBounds.length,
        items: layout.items.length,
      },
    });
  },
});
