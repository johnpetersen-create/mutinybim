// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Issue #319 Scope Item 2: Reusable Parametric Civil Standard Detail &
 * Narrative Library (`packages/bim-library`).
 */
import {
  detailAssemblyDefProblems,
  detailAssemblyPreview,
  fieldProviderRegistry,
} from "@permitzip/bim-kernel";
import { bimFormulaEngine, bimUnitsCatalog } from "../src/bim-formula";
import {
  AEC_LIBRARY,
  ALL_CIVIL_DETAIL_IDS,
  ALL_CIVIL_NARRATIVE_IDS,
  CIVIL_DETAIL_IDS,
  CIVIL_NARRATIVE_IDS,
  FileLibraryProvider,
  NOT_MODELED_LABEL,
  STANDARD_NOTE_SETS,
  buildCivilStandardDetail,
  builtinCivilDetailAssemblyItems,
  builtinLibrarySource,
  detailAssemblyItemSchema,
  formatCivilDetailLength,
  formatCivilNarrativeQuantity,
  getCivilNarrativeTemplate,
  getCivilStandardDetail,
  listCivilNarrativeTemplates,
  listCivilStandardDetails,
  listStandardNoteSets,
  renderCivilNarrativeBlock,
  validateCivilDetailParams,
} from "../src";

describe("Issue #319 — Parametric Civil Standard Detail Library", () => {
  it("exposes all 12 versioned civil standard detail templates with clean descriptors", () => {
    const listed = listCivilStandardDetails();
    expect(listed.length).toBe(12);
    expect(listed.map((d) => d.id)).toEqual(ALL_CIVIL_DETAIL_IDS);
    for (const d of listed) {
      expect(d.revision).toBe(1);
      expect(d.discipline).toBe("civil");
      expect(d.defaultScale).toBeGreaterThan(0);
      expect(d.parameters.length).toBeGreaterThanOrEqual(4);
      expect(getCivilStandardDetail(d.id)?.name).toBe(d.name);
    }

    expect(listCivilStandardDetails({ category: "esc" }).map((d) => d.id)).toEqual([
      CIVIL_DETAIL_IDS.escSiltFence,
      CIVIL_DETAIL_IDS.escConstructionEntrance,
      CIVIL_DETAIL_IDS.escInletProtection,
    ]);
    expect(listCivilStandardDetails({ search: "haunch" }).map((d) => d.id)).toEqual([
      CIVIL_DETAIL_IDS.utilityTrenchBedding,
    ]);
    expect(listCivilStandardDetails({ search: "trench" }).map((d) => d.id)).toEqual(
      expect.arrayContaining([CIVIL_DETAIL_IDS.utilityTrenchBedding, CIVIL_DETAIL_IDS.escSiltFence]),
    );
  });

  it("generates finite, bounded, vector-clean DetailAssemblyDef & SVG preview for all 12 templates in imperial and metric", () => {
    for (const id of ALL_CIVIL_DETAIL_IDS) {
      for (const unitSystem of ["imperial", "metric"] as const) {
        const built = buildCivilStandardDetail(id, { unitSystem });
        expect(built.id).toBe(id);
        expect(built.revision).toBe(1);
        expect(built.definition.widthMm).toBeGreaterThan(0);
        expect(built.definition.heightMm).toBeGreaterThan(0);
        expect(Number.isFinite(built.definition.widthMm)).toBe(true);
        expect(Number.isFinite(built.definition.heightMm)).toBe(true);
        expect(built.definition.items.length).toBeGreaterThanOrEqual(5);

        // Must pass kernel detail assembly schema & library detail_assembly item schema
        expect(detailAssemblyDefProblems(built.definition)).toEqual([]);
        expect(detailAssemblyItemSchema.safeParse(built.item).success).toBe(true);

        // Pure vector preview renders cleanly without raster images or external links
        const preview = detailAssemblyPreview(built.definition, unitSystem);
        expect(preview.ok).toBe(true);
        if (preview.ok) {
          expect(preview.svg).toContain("<svg");
          expect(preview.svg).not.toContain("<image");
          expect(preview.svg).not.toContain("file://");
          expect(preview.widthMm).toBeGreaterThan(0);
          expect(preview.heightMm).toBeGreaterThan(0);
        }
      }
    }
  });

  it("honors custom parameter overrides and reflects them in geometry and unit-formatted callouts", () => {
    const curb = buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, {
      unitSystem: "imperial",
      parameters: { curbHeightMm: 203.2, gutterWidthMm: 609.6, panThicknessMm: 203.2 },
    });
    expect(curb.parameters.curbHeightMm).toBe(203.2);
    expect(curb.parameters.gutterWidthMm).toBe(609.6);
    const notesText = curb.definition.items
      .filter((i): i is Extract<typeof i, { kind: "text_note" }> => i.kind === "text_note")
      .map((n) => n.text ?? "")
      .join("\n");
    expect(notesText).toContain('8" CURB REVEAL');
    expect(notesText).toContain("2'-0\" GUTTER PAN");

    const trenchMetric = buildCivilStandardDetail(CIVIL_DETAIL_IDS.utilityTrenchBedding, {
      unitSystem: "metric",
      parameters: { pipeDiameterMm: 450, trenchWidthMm: 1100, beddingDepthMm: 200, coverDepthMm: 1500 },
    });
    const trenchNotes = trenchMetric.definition.items
      .filter((i): i is Extract<typeof i, { kind: "text_note" }> => i.kind === "text_note")
      .map((n) => n.text ?? "")
      .join("\n");
    expect(trenchNotes).toContain("450 mm UTILITY PIPE");
    expect(trenchNotes).toContain("1.10 m WIDE TRENCH");
    expect(trenchNotes).toContain("1.50 m MIN. COVER");
    expect(trenchNotes).toContain("200 mm MIN. CRUSHED STONE");

    expect(formatCivilDetailLength(152.4, "imperial")).toBe('6"');
    expect(formatCivilDetailLength(609.6, "imperial")).toBe("2'-0\"");
    expect(formatCivilDetailLength(150, "metric")).toBe("150 mm");
  });

  it("fails closed on negative, zero, NaN, out-of-range, non-integer, unknown, or geometrically invalid parameters", () => {
    expect(() => validateCivilDetailParams("builtin:detail_assembly:does_not_exist")).toThrow(/Unknown civil standard detail/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { curbHeightMm: -10 } })).toThrow(/positive/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { curbHeightMm: 0 } })).toThrow(/positive/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { curbHeightMm: Number.NaN } })).toThrow(/finite number/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { curbHeightMm: Number.POSITIVE_INFINITY } })).toThrow(/finite number/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { curbHeightMm: 99999 } })).toThrow(/outside allowed range/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.curbAndGutter, { parameters: { madeUpParam: 100 } })).toThrow(/unknown parameter "madeUpParam"/);
    expect(() => buildCivilStandardDetail(CIVIL_DETAIL_IDS.dumpsterPad, { parameters: { bollardCount: 2.5 } })).toThrow(/whole number/);
    // Cross-parameter geometric invariant: trench too narrow for pipe
    expect(() =>
      buildCivilStandardDetail(CIVIL_DETAIL_IDS.utilityTrenchBedding, {
        parameters: { pipeDiameterMm: 600, trenchWidthMm: 700 },
      }),
    ).toThrow(/trenchWidthMm must exceed pipeDiameterMm/);
    // Cross-parameter invariant: bollard footing too small for pipe
    expect(() =>
      buildCivilStandardDetail(CIVIL_DETAIL_IDS.bollard, {
        parameters: { pipeDiameterMm: 300, footingDiameterMm: 350 },
      }),
    ).toThrow(/footingDiameterMm must exceed pipeDiameterMm/);
  });

  it("ships all 12 civil standard details inside AEC_LIBRARY.detailAssemblies and loads cleanly via FileLibraryProvider", async () => {
    const shipped = builtinCivilDetailAssemblyItems();
    expect(shipped.length).toBe(12);
    expect((AEC_LIBRARY.detailAssemblies ?? []).map((d) => d.id)).toEqual(ALL_CIVIL_DETAIL_IDS);

    const provider = new FileLibraryProvider({
      sources: [builtinLibrarySource()],
      env: { formula: bimFormulaEngine, units: bimUnitsCatalog, registry: fieldProviderRegistry() },
    });
    await provider.load();
    const details = await provider.list("builtin", { type: "detail_assembly" });
    expect(details.map((d) => d.id)).toEqual(ALL_CIVIL_DETAIL_IDS);
  });
});

describe("Issue #319 — Civil Narrative & Specification Table Blocks", () => {
  it("lists all 5 structured civil narrative templates and registers civil sets in STANDARD_NOTE_SETS", () => {
    const templates = listCivilNarrativeTemplates();
    expect(templates.length).toBe(5);
    expect(templates.map((t) => t.id)).toEqual(ALL_CIVIL_NARRATIVE_IDS);
    for (const t of templates) {
      expect(t.revision).toBe(1);
      expect(t.discipline).toBe("civil");
      expect(getCivilNarrativeTemplate(t.id)?.name).toBe(t.name);
    }

    expect(listCivilNarrativeTemplates({ kind: "table" }).map((t) => t.id)).toEqual([
      CIVIL_NARRATIVE_IDS.escSeedingTable,
      CIVIL_NARRATIVE_IDS.certificationBlock,
    ]);
    expect(listCivilNarrativeTemplates({ search: "seeding" }).map((t) => t.id)).toEqual([
      CIVIL_NARRATIVE_IDS.escSeedingTable,
    ]);

    const civilNoteSets = listStandardNoteSets("civil");
    expect(civilNoteSets.map((s) => s.id)).toEqual(["civil-general", "civil-utilities"]);
    expect(STANDARD_NOTE_SETS.some((s) => s.id === "civil-general")).toBe(true);
  });

  it("binds live model quantities in imperial and metric units and honestly reports 'not modeled' when absent or zero", () => {
    // 1. Live quantities present
    const esc = renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.escSequence, {
      unitSystem: "imperial",
      quantities: {
        disturbedAreaM2: 6070.28, // ~1.50 ac
        siltFenceLengthM: 121.92, // 400 LF
        constructionEntranceCount: 1,
        inletProtectionCount: 0, // absent -> must print "not modeled"
      },
    });
    expect(esc.kind).toBe("spec_sheet");
    if (esc.kind === "spec_sheet") {
      const qtySection = esc.spec.sections.find((s) => s.code === "QUANTITIES");
      expect(qtySection).toBeDefined();
      const joined = qtySection!.paragraphs.join("\n");
      expect(joined).toContain("1.50 ac");
      expect(joined).toContain("400 LF");
      expect(joined).toContain("1 EA");
      expect(joined).toContain(`Protected Storm Inlets: ${NOT_MODELED_LABEL}`);
    }

    // 2. Empty model (no quantities): every bound metric honestly says "not modeled"
    const utilEmpty = renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.utilityNotes, {
      unitSystem: "metric",
      quantities: {},
    });
    expect(utilEmpty.boundQuantities.every((q) => !q.modeled && q.formatted === NOT_MODELED_LABEL)).toBe(true);

    // 3. Seeding table binds area in metric units
    const seed = renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.escSeedingTable, {
      unitSystem: "metric",
      quantities: { disturbedAreaM2: 4500, seedingAreaM2: 2200 },
    });
    expect(seed.kind).toBe("table");
    if (seed.kind === "table") {
      expect(seed.columns.length).toBe(6);
      expect(seed.rows.length).toBe(5);
      expect(seed.rows[0]!.area).toContain("0.45 ha");
      expect(seed.rows[2]!.area).toContain("0.22 ha");
    }

    // 4. Certification block stays neutral and never fabricates signatures or review approval
    const cert = renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.certificationBlock, {
      unitSystem: "imperial",
      projectName: "Synthetic Commerce Park",
      preparedBy: "Test Civil Studio",
      quantities: { parcelAreaM2: 12140.57 },
    });
    expect(cert.kind).toBe("table");
    if (cert.kind === "table") {
      const text = cert.rows.map((r) => `${r.block} ${r.statement} ${r.signoff}`).join("\n");
      expect(text).toContain("Synthetic Commerce Park");
      expect(text).toContain("3.00 ac");
      expect(text).toContain(`LOD Area: ${NOT_MODELED_LABEL}`);
      expect(text.toLowerCase()).not.toContain("licensed review");
    }

    expect(formatCivilNarrativeQuantity(undefined, "length", "imperial")).toBe(NOT_MODELED_LABEL);
    expect(formatCivilNarrativeQuantity(0, "area", "metric")).toBe(NOT_MODELED_LABEL);
  });

  it("refuses unknown narrative IDs, unknown quantity keys, and negative/NaN quantities fail-closed", () => {
    expect(() => renderCivilNarrativeBlock("does_not_exist")).toThrow(/Unknown civil narrative template/);
    expect(() => renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.generalNotes, { quantities: { disturbedAreaM2: -5 } })).toThrow(/non-negative finite number/);
    expect(() => renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.generalNotes, { quantities: { stormPipeLengthM: Number.NaN } })).toThrow(/non-negative finite number/);
    expect(() =>
      renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.generalNotes, {
        quantities: { bogusKey: 12 } as unknown as Record<string, number>,
      }),
    ).toThrow(/Unknown civil narrative quantity/);
    expect(() => renderCivilNarrativeBlock(CIVIL_NARRATIVE_IDS.generalNotes, { widthMm: 20 })).toThrow(/widthMm must be at least 80/);
  });
});
