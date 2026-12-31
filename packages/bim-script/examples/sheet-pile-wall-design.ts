/**
 * Sheet pile wall design (USACE EM 1110-2-2504 / USS Steel Sheet Piling Design
 * Manual): runs both a cantilever retaining wall (SPW-1) in dry medium-dense
 * sand and an anchored free-earth waterfront bulkhead (SPW-2) with differential
 * hydrostatic head, records the geotechnical design decision in the Provenance
 * Storybook, and places both live calculation sheet blocks onto sheet C-509
 * with verified non-overlapping paper coordinates.
 *
 * Run: npm run example -- sheet-pile-wall-design
 */
import { defineScript, civil, documents, units, type CivilSheetPileWallSpec } from "@permitzip/bim-script";

const cantileverSpec: CivilSheetPileWallSpec = {
  wallType: "cantilever",
  retainedHeight: units.ft(12),
  frictionAngleDeg: 32,
  soilUnitWeightPcf: 120,
  surchargePsf: 200,
  passiveFs: 1.5,
  embedmentIncreasePct: 30,
  steelFyKsi: 50,
  allowableStressFactor: 0.65,
  mark: "SPW-1",
  basis: "Geotechnical Report Borehole B-1 (dry medium-dense sand, synthetic)",
};

const anchoredSpec: CivilSheetPileWallSpec = {
  wallType: "anchored_free_earth",
  retainedHeight: units.ft(18),
  anchorDepth: units.ft(4),
  waterTableDepth: units.ft(5),
  dredgeWaterDepth: units.ft(11),
  frictionAngleDeg: 33,
  soilUnitWeightPcf: 120,
  saturatedUnitWeightPcf: 125,
  surchargePsf: 250,
  passiveFs: 1.5,
  embedmentIncreasePct: 20,
  steelFyKsi: 50,
  allowableStressFactor: 0.65,
  providedSection: "PZC26",
  mark: "SPW-2",
  basis: "Waterfront Bulkhead Geotechnical Basis (6 ft differential head, synthetic)",
};

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"], calc: ["civil.sheet_pile_wall"] },
  parameters: {
    sheet: { type: "text", default: "C-509", label: "Sheet number" },
  },
  notes: {
    publicNote:
      "Design cantilever (SPW-1) and anchored free-earth (SPW-2) steel sheet pile walls per USACE EM 1110-2-2504 and place live calculation blocks on sheet C-509.",
  },
  run(ctx, params) {
    ctx.label("Create USACE EM 1110-2-2504 sheet pile wall calculation sheet");
    ctx.note({
      publicNote:
        "Evaluated SPW-1 (12 ft cantilever wall) and SPW-2 (18 ft anchored free-earth bulkhead with 6 ft differential water head) per USACE EM 1110-2-2504 and placed live calculation blocks on sheet C-509.",
    });

    const spw1Run = civil.sheetPileWall(ctx, cantileverSpec);
    const spw2Run = civil.sheetPileWall(ctx, anchoredSpec);
    if (!spw1Run.ok) throw new Error(`SPW-1 calc failed: ${spw1Run.reason}`);
    if (!spw2Run.ok) throw new Error(`SPW-2 calc failed: ${spw2Run.reason}`);

    ctx.decisions.record({
      subject: { kind: "model" },
      key: "sheet_pile_design_basis",
      value: "USACE EM 1110-2-2504 (FS_p = 1.5, Fb = 0.65 Fy, A572 Gr. 50)",
      reasoning:
        "Cantilever SPW-1 auto-selected lightest compliant PZC section with +30% embedment; anchored SPW-2 verified PZC26 under 6 ft unbalanced hydrostatic head with +20% embedment and 1.25T tie-rod design tension.",
      publicNote: "Adopted USACE EM 1110-2-2504 factored passive and allowable bending stress basis for SPW-1 and SPW-2.",
      decidedBy: "civil_engineer",
    });

    const sheetNumber = String(params.sheet || "C-509");
    const sheet = documents.sheet(ctx, {
      number: sheetNumber,
      name: "SHEET PILE WALL DESIGN (USACE EM 1110-2-2504)",
      discipline: "civil",
    });

    const spw1Block = civil.sheetPileWallBlock(cantileverSpec);
    const spw2Block = civil.sheetPileWallBlock(anchoredSpec);

    const spw1ItemId = documents.placeCalcBlock(ctx, sheet, spw1Block.template, { x: units.mm(25), y: units.mm(25) }, {
      title: "SPW-1 — CANTILEVER SHEET PILE WALL (H = 12 FT)",
      options: spw1Block.options,
    });
    const spw2ItemId = documents.placeCalcBlock(ctx, sheet, spw2Block.template, { x: units.mm(445), y: units.mm(25) }, {
      title: "SPW-2 — ANCHORED FREE-EARTH BULKHEAD (H = 18 FT)",
      options: spw2Block.options,
    });

    const layout = documents.inspectSheetLayout(ctx, sheet);
    ctx.report("Sheet pile wall design", {
      sheetNumber,
      spw1ItemId,
      spw2ItemId,
      spw1Values: Object.fromEntries(spw1Run.run.values.map((v) => [v.key, v.value])),
      spw2Values: Object.fromEntries(spw2Run.run.values.map((v) => [v.key, v.value])),
      layout: {
        overlaps: layout.overlaps.length,
        outOfBounds: layout.outOfBounds.length,
        items: layout.items.length,
      },
    });
  },
});
